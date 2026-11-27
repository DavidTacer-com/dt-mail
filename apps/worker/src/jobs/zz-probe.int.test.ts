import { applyLocalFlagChanges, applyLocalMoves, enqueueMailJob, isLocalUid, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { detachFolders } from "../envelopes/store.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { WRITEBACK_MOVES } from "./moves.js";
import { MAX_ATTEMPTS } from "./queue.js";
import { runNextJob, type RunnerDeps } from "./runner.js";

// Move write-back against Dovecot (TASK-013-2): a local move reaches the server (checked by a second IMAP client), the
// placeholder takes the real UID, nothing is lost or duplicated on retries, moves changed before or during the
// write-back end where the user left them, and a refused move goes back.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const FOLDERS = ["INBOX", "Archive", "Trash", "Junk"];
const raw = (id: string) => `From: ana@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody\r\n`;
const settleOtherJobs = () => t.db.updateTable("mail_jobs").set({ state: "done" }).where("state", "=", "queued").execute();

async function setup(prefix: string, ids: string[]) {
  await settleOtherJobs();
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const id of ids) await c.append("INBOX", raw(id));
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

/** Message-ID → folders on the server (second client), each with its count when more than one copy. */
async function server(user: string): Promise<Record<string, string>> {
  const c = await connectImap(user);
  const out: Record<string, string[]> = {};
  try {
    for (const path of FOLDERS) {
      const lock = await c.getMailboxLock(path, { readOnly: true });
      try {
        if (!(c.mailbox && c.mailbox.exists)) continue;
        for await (const m of c.fetch("1:*", { envelope: true }, { uid: true })) (out[m.envelope!.messageId!.replace(/^<|@.*$/g, "")] ??= []).push(path);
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

/** What the API's move does: local move + the write-back job, in one transaction. */
async function move(account: MailboxAccount, hdr: string, from: string, to: string) {
  const loc = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["l.folder_id", "l.uid"])
    .where("m.mailbox_id", "=", account.mailboxId)
    .where("m.message_id_hdr", "=", `${hdr}@dt-mail.test`)
    .where("l.folder_id", "=", await folderId(account, from))
    .executeTakeFirstOrThrow();
  const toId = await folderId(account, to);
  await t.db.transaction().execute(async (trx) => {
    await applyLocalMoves(trx, account, [{ folderId: loc.folder_id, uid: String(loc.uid), toFolderId: toId }]);
    await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_MOVES, payload: {}, dedupeKey: `moves:${account.mailboxId}` });
  });
}

const pending = (account: MailboxAccount) => t.db.selectFrom("pending_moves").select(["from_uid", "copied_uid"]).where("mailbox_id", "=", account.mailboxId).execute();
const jobState = async (account: MailboxAccount) =>
  t.db.selectFrom("mail_jobs").select(["state", "last_error_code"]).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_MOVES).orderBy("created_at", "desc").executeTakeFirstOrThrow();

type Proto = Record<string, (...a: unknown[]) => Promise<unknown>>;
/** Replaces an ImapFlow method for the duration of `fn`. */
async function patched<T>(method: string, impl: (orig: (...a: unknown[]) => Promise<unknown>, self: ImapFlow, args: unknown[]) => Promise<unknown>, fn: () => Promise<T>): Promise<T> {
  const proto = (await import("imapflow")).ImapFlow.prototype as unknown as Proto;
  const orig = proto[method]!;
  proto[method] = async function (this: ImapFlow, ...args: unknown[]) {
    return impl((...a) => orig.apply(this, a), this, args);
  };
  try {
    return await fn();
  } finally {
    proto[method] = orig;
  }
}

/** A connection whose server seems to lack the given capabilities. */
const without = (...caps: string[]) => async (a: MailboxAccount) => {
  const c = await connectMailbox(a);
  for (const cap of caps) c.capabilities.delete(cap);
  return c;
};

async function otherClient(user: string, path: string, fn: (c: ImapFlow) => Promise<void>) {
  const c = await connectImap(user);
  try {
    const lock = await c.getMailboxLock(path);
    try { await fn(c); } finally { lock.release(); }
  } finally { await c.logout(); }
}
const locs = (account: MailboxAccount) => t.db.selectFrom("message_locations as l").innerJoin("folders as f", "f.id", "l.folder_id").select(["f.path", "l.uid", "l.seen"]).where("f.mailbox_id", "=", account.mailboxId).execute();

describe("probe2", () => {
  it("P2b COPY done, removal fails, user undoes before retry; Archive had 3 older", async () => {
    const { user, account, deps } = await setup("pz2b", ["p2", "q2", "r2", "s2"]);
    const c = await connectImap(user);
    try { for (const id of ["x2", "y2", "z2"]) await c.append("Archive", raw(id)); } finally { await c.logout(); }
    await syncMailboxIncremental(deps, account.mailboxId);
    console.log("P2b start", await cache(account.mailboxId));
    await move(account, "p2", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    await patched("messageDelete", async () => false, () => runNextJob(noMove));
    console.log("P2b pending", await pending(account));
    await move(account, "p2", "Archive", "INBOX"); // undo
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).execute();
    await runNextJob(noMove);
    console.log("P2b job", await jobState(account), "pending", await pending(account));
    console.log("P2b cache", await cache(account.mailboxId), "server", await server(user));
    const orphans = await t.db.selectFrom("messages as m").select("m.message_id_hdr").where("m.mailbox_id", "=", account.mailboxId).where(({ not, exists, selectFrom }) => not(exists(selectFrom("message_locations").select("uid").whereRef("message_locations.message_id", "=", "m.id")))).execute();
    console.log("P2b orphan message rows", orphans.length);
  });

  it("P6 COPY executed but answer lost -> retry copies again", async () => {
    const { user, account, deps } = await setup("pz6", ["p6"]);
    await move(account, "p6", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    await patched("messageCopy", async (orig, _s, args) => (await orig(...args), false), () => runNextJob(noMove));
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).execute();
    await runNextJob(noMove);
    console.log("P6 server", await server(user), "cache", await cache(account.mailboxId));
  });

  it("P7 MOVE executed but answer lost -> retry: message row recreated, flag change lost", async () => {
    const { user, account, deps } = await setup("pz7", ["p7"]);
    const idBefore = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).id;
    await move(account, "p7", "INBOX", "Archive");
    const loc = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("folder_id", "=", await folderId(account, "Archive")).executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag: "\\Flagged", value: true }]));
    await t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "=", account.mailboxId).where("kind", "=", "writeback.flags").execute();
    await patched("messageMove", async (orig, _s, args) => (await orig(...args), false), () => runNextJob(deps));
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).execute();
    await runNextJob(deps);
    console.log("P7 cache after retry", await cache(account.mailboxId), "pending flags", await t.db.selectFrom("pending_flag_ops").select("flag").where("mailbox_id", "=", account.mailboxId).execute());
    await syncMailboxIncremental(deps, account.mailboxId);
    const idAfter = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).executeTakeFirst())?.id;
    console.log("P7 after sync", await cache(account.mailboxId), "same id", idBefore === idAfter, await locs(account), "server", await server(user));
  });
});

describe.skip("probe", () => {
  it("P1 COPY done, removal fails until given up -> revert", async () => {
    const { user, account, deps } = await setup("pz1", ["p1"]);
    await move(account, "p1", "INBOX", "Archive");
    await t.db.updateTable("mail_jobs").set({ attempts: MAX_ATTEMPTS - 1 }).where("mailbox_id", "=", account.mailboxId).where("state", "=", "queued").execute();
    await patched("messageDelete", async () => false, () => runNextJob({ ...deps, connect: without("MOVE") }));
    console.log("P1 job", await jobState(account), "pending", await pending(account));
    console.log("P1 cache", await cache(account.mailboxId), "server", await server(user));
    await syncMailboxIncremental(deps, account.mailboxId);
    await syncMailboxIncremental(deps, account.mailboxId);
    console.log("P1 after sync cache", await cache(account.mailboxId), await locs(account));
  });

  it("P2 COPY done, removal fails, user undoes (moves back) before retry", async () => {
    const { user, account, deps } = await setup("pz2", ["p2", "q2", "r2", "s2"]);
    // make target-uid space differ from source: put extra mail in INBOX first so UIDs differ
    await move(account, "p2", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    await patched("messageDelete", async () => false, () => runNextJob(noMove));
    console.log("P2 pending", await pending(account));
    await move(account, "p2", "Archive", "INBOX"); // undo
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).execute();
    await runNextJob(noMove);
    console.log("P2 job", await jobState(account), "pending", await pending(account));
    console.log("P2 cache", await cache(account.mailboxId), await locs(account), "server", await server(user));
  });

  it("P3 archive + undo before job; other client sets Seen meanwhile; cancel -> stale flag?", async () => {
    const { user, account, deps } = await setup("pz3", ["p3", "q3"]);
    await syncMailboxIncremental(deps, account.mailboxId);
    await move(account, "p3", "INBOX", "Archive");
    await move(account, "q3", "INBOX", "Archive");
    await otherClient(user, "INBOX", async (c) => {
      await c.messageFlagsAdd({ header: { "message-id": "p3@dt-mail.test" } }, ["\\Seen"]);
      await c.messageDelete({ header: { "message-id": "q3@dt-mail.test" } });
    });
    const r = await syncMailboxIncremental(deps, account.mailboxId);
    console.log("P3 modes", r.modes);
    await move(account, "p3", "Archive", "INBOX");
    await move(account, "q3", "Archive", "INBOX");
    await runNextJob(deps);
    for (let i = 0; i < 2; i++) console.log("P3 sync modes", (await syncMailboxIncremental(deps, account.mailboxId)).modes);
    console.log("P3 cache", await cache(account.mailboxId), await locs(account), "server", await server(user));
  });

  it("P4 flag on placeholder, flags job runs first, move refused for good -> flag op stuck?", async () => {
    const { account, deps } = await setup("pz4", ["p4"]);
    await move(account, "p4", "INBOX", "Archive");
    const loc = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("folder_id", "=", await folderId(account, "Archive")).executeTakeFirstOrThrow();
    await t.db.transaction().execute(async (trx) => {
      await applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag: "\\Flagged", value: true }]);
      await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: "writeback.flags", payload: {}, dedupeKey: `flags:${account.mailboxId}`, runAfter: new Date(Date.now() - 60000) });
    });
    // flags job first
    await t.db.updateTable("mail_jobs").set({ run_after: new Date(Date.now() + 3600_000) }).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_MOVES).execute();
    await runNextJob(deps);
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).where("kind", "=", WRITEBACK_MOVES).execute();
    await runNextJob({ ...deps, connect: without("MOVE", "UIDPLUS") });
    console.log("P4 jobs", await t.db.selectFrom("mail_jobs").select(["kind", "state", "last_error_code"]).where("mailbox_id", "=", account.mailboxId).execute());
    console.log("P4 pending flags", await t.db.selectFrom("pending_flag_ops").select(["uid", "flag", "value"]).where("mailbox_id", "=", account.mailboxId).execute());
    console.log("P4 cache", await cache(account.mailboxId));
  });
});
