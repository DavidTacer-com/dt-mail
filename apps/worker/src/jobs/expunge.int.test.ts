import { applyLocalMoves, enqueueMailJob, expungeLocally, isLocalUid, migrateToLatest, WRITEBACK_EXPUNGE } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { WRITEBACK_MOVES } from "./moves.js";
import { runNextJob, type RunnerDeps } from "./runner.js";

// "Delete forever" against Dovecot (TASK-023-1, ADR-042): the local delete (what the api does) is gone from the cache at
// once and stays gone through a sync, the worker expunges exactly those UIDs on the server (checked by a second IMAP
// client), a move not yet written is deleted at its source, a reset folder is never written, and a server without
// UIDPLUS gets a plain EXPUNGE (the documented risk: other \Deleted messages of that folder go too).

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string) => `From: ana@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody\r\n`;
const settleOtherJobs = () => t.db.updateTable("mail_jobs").set({ state: "done" }).where("state", "=", "queued").execute();

async function setup(prefix: string, mail: Record<string, string[]>) {
  await settleOtherJobs();
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const [path, ids] of Object.entries(mail)) for (const id of ids) await c.append(path, raw(id));
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  const deps: RunnerDeps & { db: TestDatabase["db"] } = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} };
  await syncFolders(deps, account.mailboxId);
  await syncEnvelopes(deps, account.mailboxId);
  return { user, account, deps };
}

/** Message-ID → folders on the server (second client); `!` marks a copy flagged \Deleted. */
async function server(user: string, folders = ["INBOX", "Archive", "Trash"]): Promise<Record<string, string>> {
  const c = await connectImap(user);
  const out: Record<string, string[]> = {};
  try {
    for (const path of folders) {
      const lock = await c.getMailboxLock(path, { readOnly: true });
      try {
        if (!(c.mailbox && c.mailbox.exists)) continue;
        for await (const m of c.fetch("1:*", { envelope: true, flags: true }, { uid: true }))
          (out[m.envelope!.messageId!.replace(/^<|@.*$/g, "")] ??= []).push(`${path}${m.flags?.has("\\Deleted") ? "!" : ""}`);
      } finally {
        lock.release();
      }
    }
  } finally {
    await c.logout();
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sort().join(" ")]));
}

/** The same in the cache; a placeholder location shows as `Path*`. */
async function cache(mailboxId: string): Promise<Record<string, string>> {
  const rows = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["m.message_id_hdr", "f.path", "l.uid"])
    .where("f.mailbox_id", "=", mailboxId)
    .execute();
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.message_id_hdr!.replace(/@.*$/, "")] ??= []).push(`${r.path}${isLocalUid(r.uid) ? "*" : ""}`);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sort().join(" ")]));
}

const folderId = async (account: MailboxAccount, path: string) =>
  (await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", account.mailboxId).where("path", "=", path).executeTakeFirstOrThrow()).id;

const location = async (account: MailboxAccount, hdr: string, path: string) =>
  t.db
    .selectFrom("message_locations as l")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["l.folder_id", "l.uid", "m.id as message_id"])
    .where("m.mailbox_id", "=", account.mailboxId)
    .where("m.message_id_hdr", "=", `${hdr}@dt-mail.test`)
    .where("l.folder_id", "=", await folderId(account, path))
    .executeTakeFirstOrThrow();

/** What the api's deleteForever does: local delete + the job, one transaction. */
async function deleteForever(account: MailboxAccount, hdrs: string[], path = "Trash") {
  const locs = await Promise.all(hdrs.map((h) => location(account, h, path)));
  return t.db.transaction().execute(async (trx) => {
    const res = await expungeLocally(trx, account, locs.map((l) => ({ folderId: l.folder_id, uid: String(l.uid) })));
    if (res.queued) await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_EXPUNGE, payload: {}, dedupeKey: `expunge:${account.mailboxId}` });
    return res;
  });
}

const pendingRows = (account: MailboxAccount) => t.db.selectFrom("pending_expunges").select(["folder_id", "uid"]).where("mailbox_id", "=", account.mailboxId).execute();
const lastJob = (account: MailboxAccount) =>
  t.db.selectFrom("mail_jobs").select(["state", "last_error_code"]).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_EXPUNGE).orderBy("created_at", "desc").executeTakeFirstOrThrow();

/** Flags a message \Deleted on the server without expunging it (another client's half-finished delete). */
async function markDeleted(user: string, path: string, hdr: string) {
  const c = await connectImap(user);
  try {
    const lock = await c.getMailboxLock(path);
    try {
      await c.messageFlagsAdd({ header: { "message-id": `${hdr}@dt-mail.test` } }, ["\\Deleted"]);
    } finally {
      lock.release();
    }
  } finally {
    await c.logout();
  }
}

/** A connection whose server seems to lack the given capabilities. */
const without = (...caps: string[]) => async (a: MailboxAccount) => {
  const c: ImapFlow = await connectMailbox(a);
  for (const cap of caps) c.capabilities.delete(cap);
  return c;
};

describe("delete forever write-back (TASK-023-1)", () => {
  it("removes the copy locally at once, keeps it out through a sync, and expunges exactly that UID on the server", async () => {
    const { user, account, deps } = await setup("xp-basic", { Trash: ["xa", "xb", "xc"] });
    await markDeleted(user, "Trash", "xc"); // someone else's \Deleted mark: UID EXPUNGE must leave it alone
    const before = await location(account, "xa", "Trash");
    const res = await deleteForever(account, ["xa"]);
    expect(res).toMatchObject({ removed: 1, queued: 1, messageIds: [before.message_id] });
    expect(res.changes.messageDeletes).toEqual([before.message_id]);
    // Gone locally: location, message, body and attachment rows (cascade).
    expect(await cache(account.mailboxId)).toEqual({ xb: "Trash", xc: "Trash" });
    expect(await t.db.selectFrom("messages").select("id").where("id", "=", before.message_id).execute()).toEqual([]);
    // A sync before the worker ran does not bring it back (the UID is below the stored UIDNEXT).
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ xb: "Trash", xc: "Trash" });
    expect(await server(user)).toEqual({ xa: "Trash", xb: "Trash", xc: "Trash!" });

    expect(await runNextJob(deps)).toBe(true);
    expect(await lastJob(account)).toEqual({ state: "done", last_error_code: null });
    expect(await server(user)).toEqual({ xb: "Trash", xc: "Trash!" });
    expect(await pendingRows(account)).toEqual([]);
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ xb: "Trash", xc: "Trash" });
  });

  it("keeps the message and its other copies when only its Trash copy is deleted", async () => {
    const { user, account, deps } = await setup("xp-copies", { Archive: ["xd"], Trash: ["xd"] });
    const res = await deleteForever(account, ["xd"]);
    expect(res.changes.messageDeletes).toEqual([]);
    expect(res.changes.messageUpserts).toHaveLength(1);
    expect(await cache(account.mailboxId)).toEqual({ xd: "Archive" });
    await runNextJob(deps);
    expect(await server(user)).toEqual({ xd: "Archive" });
  });

  it("deletes a move into Trash that is not on the server yet at its source", async () => {
    const { user, account, deps } = await setup("xp-placeholder", { INBOX: ["xe", "xf"] });
    const src = await location(account, "xe", "INBOX");
    const trash = await folderId(account, "Trash");
    await t.db.transaction().execute((trx) => applyLocalMoves(trx, account, [{ folderId: src.folder_id, uid: String(src.uid), toFolderId: trash }]));
    expect(await cache(account.mailboxId)).toEqual({ xe: "Trash*", xf: "INBOX" });
    const res = await deleteForever(account, ["xe"]);
    expect(res).toMatchObject({ removed: 1, queued: 1 });
    expect(await t.db.selectFrom("pending_moves").select("id").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
    expect(await cache(account.mailboxId)).toEqual({ xf: "INBOX" });
    // The move job (if one was queued) has nothing left; the expunge job deletes it in INBOX, where the server has it.
    await t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_MOVES).execute();
    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({ xf: "INBOX" });
  });

  it("deletes both the copy and the source of a COPY-fallback move whose source removal was left", async () => {
    const { user, account, deps } = await setup("xp-copied", { INBOX: ["xg"] });
    const src = await location(account, "xg", "INBOX");
    const trash = await folderId(account, "Trash");
    await t.db.transaction().execute(async (trx) => {
      await applyLocalMoves(trx, account, [{ folderId: src.folder_id, uid: String(src.uid), toFolderId: trash }]);
      await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_MOVES, payload: {}, dedupeKey: `moves:${account.mailboxId}` });
    });
    // No MOVE: COPY is done and recorded, the source removal fails (the job retries later).
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageDelete: (...a: unknown[]) => Promise<boolean> };
    const orig = proto.messageDelete;
    proto.messageDelete = async () => false;
    try {
      await runNextJob({ ...deps, connect: without("MOVE") });
    } finally {
      proto.messageDelete = orig;
    }
    expect(await t.db.selectFrom("pending_moves").select(["copied_uid"]).where("mailbox_id", "=", account.mailboxId).execute()).toEqual([{ copied_uid: expect.any(String) }]);
    expect(await server(user)).toEqual({ xg: "INBOX Trash" });
    const res = await deleteForever(account, ["xg"]);
    expect(res).toMatchObject({ removed: 1, queued: 2 });
    await t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_MOVES).execute();
    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({});
    expect(await cache(account.mailboxId)).toEqual({});
  });

  it("never writes a row whose folder was reset (other UIDVALIDITY): the UID names another message", async () => {
    const { user, account, deps } = await setup("xp-reset", { Trash: ["xh"] });
    await deleteForever(account, ["xh"]);
    await t.db.updateTable("pending_expunges").set({ uidvalidity: "1" }).where("mailbox_id", "=", account.mailboxId).execute();
    expect(await runNextJob(deps)).toBe(true);
    expect(await pendingRows(account)).toEqual([]);
    expect(await server(user)).toEqual({ xh: "Trash" });
  });

  it("without UIDPLUS expunges with a plain EXPUNGE, which also removes other \\Deleted copies of that folder (ADR-042 risk)", async () => {
    const { user, account, deps } = await setup("xp-plain", { Trash: ["xi", "xj", "xk"] });
    await markDeleted(user, "Trash", "xk");
    await deleteForever(account, ["xi"]);
    const logged: unknown[] = [];
    expect(await runNextJob({ ...deps, connect: without("UIDPLUS"), log: (l) => logged.push(l) })).toBe(true);
    expect(await server(user)).toEqual({ xj: "Trash" });
    expect(logged).toContainEqual(expect.objectContaining({ msg: "mail job done", result: { expunged: 1, dropped: 0, plain: 1 } }));
  });

  it("only touches the given mailbox: another user's mailbox with the same mail keeps everything", async () => {
    const a = await setup("xp-own-a", { Trash: ["xl"] });
    const b = await setup("xp-own-b", { Trash: ["xl"] });
    // A's api call can only name A's locations; B's location given to A's mailbox ref is ignored.
    const bLoc = await location(b.account, "xl", "Trash");
    const res = await t.db.transaction().execute((trx) => expungeLocally(trx, a.account, [{ folderId: bLoc.folder_id, uid: String(bLoc.uid) }]));
    expect(res).toMatchObject({ removed: 0, queued: 0 });
    await deleteForever(a.account, ["xl"]);
    await runNextJob(a.deps);
    expect(await server(a.user)).toEqual({});
    expect(await server(b.user)).toEqual({ xl: "Trash" });
    expect(await cache(b.account.mailboxId)).toEqual({ xl: "Trash" });
  });
});
