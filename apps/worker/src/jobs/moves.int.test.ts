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

describe("move write-back against Dovecot", () => {
  it("archive reaches the server; the placeholder takes the real UID; a sync before the job keeps the local move", async () => {
    const { user, account, deps } = await setup("m013a", ["a", "b"]);
    await move(account, "a", "INBOX", "Archive");
    expect(await cache(account.mailboxId)).toEqual({ a: "Archive*", b: "INBOX" });
    // A sync pass before the job (full diff of INBOX: the server still has "a" there).
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ a: "Archive*", b: "INBOX" });
    expect(await server(user)).toEqual({ a: "INBOX", b: "INBOX" });

    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({ a: "Archive", b: "INBOX" });
    expect(await cache(account.mailboxId)).toEqual({ a: "Archive", b: "INBOX" });
    expect(await pending(account)).toEqual([]);
    expect((await jobState(account)).state).toBe("done");
    // The next pass reads the moved message as new mail in Archive: the same location, no second copy.
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ a: "Archive", b: "INBOX" });
    expect(await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).execute()).toHaveLength(2);
  });

  it("moved on before the write-back: one MOVE to the last folder; moved back: no IMAP command, the original UID again", async () => {
    const { user, account, deps } = await setup("m013b", ["c", "d"]);
    const uidOf = async (hdr: string) =>
      (await t.db.selectFrom("message_locations as l").innerJoin("messages as m", "m.id", "l.message_id").select("l.uid").where("m.mailbox_id", "=", account.mailboxId).where("m.message_id_hdr", "=", `${hdr}@dt-mail.test`).executeTakeFirstOrThrow()).uid;
    const before = await uidOf("d");
    await move(account, "c", "INBOX", "Archive");
    await move(account, "c", "Archive", "Trash");
    await move(account, "d", "INBOX", "Junk");
    await move(account, "d", "Junk", "INBOX"); // undo
    expect(await cache(account.mailboxId)).toEqual({ c: "Trash*", d: "INBOX*" });
    const calls: unknown[][] = [];
    await patched("messageMove", (orig, _self, args) => (calls.push(args), orig(...args)), () => runNextJob(deps));
    expect(calls.map((a) => a[1])).toEqual(["Trash"]);
    expect(await server(user)).toEqual({ c: "Trash", d: "INBOX" });
    expect(await cache(account.mailboxId)).toEqual({ c: "Trash", d: "INBOX" });
    expect(await uidOf("d")).toBe(before);
  });

  it("moved on while the MOVE runs: continues from where the message is on the server", async () => {
    const { user, account, deps } = await setup("m013c", ["e"]);
    await move(account, "e", "INBOX", "Archive");
    await patched(
      "messageMove",
      async (orig, _self, args) => {
        const res = await orig(...args);
        await move(account, "e", "Archive", "Junk"); // the user, during the command
        return res;
      },
      () => runNextJob(deps),
    );
    expect(await server(user)).toEqual({ e: "Archive" });
    expect(await cache(account.mailboxId)).toEqual({ e: "Junk*" });
    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({ e: "Junk" });
    expect(await cache(account.mailboxId)).toEqual({ e: "Junk" });
  });

  it("without MOVE: COPY + UID EXPUNGE; a failed removal is retried without a second COPY", async () => {
    const { user, account, deps } = await setup("m013d", ["f", "g"]);
    // Another message marked \\Deleted by someone else in INBOX must survive (a plain EXPUNGE would remove it).
    const c = await connectImap(user);
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageFlagsAdd({ header: { "message-id": "g@dt-mail.test" } }, ["\\Deleted"]);
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    await move(account, "f", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    let copies = 0;
    await patched(
      "messageCopy",
      (orig, _self, args) => (copies++, orig(...args)),
      () => patched("messageDelete", async () => false, () => runNextJob(noMove)),
    );
    expect(copies).toBe(1);
    expect(await pending(account)).toEqual([{ from_uid: expect.any(String), copied_uid: expect.any(String) }]);
    expect((await jobState(account)).state).toBe("queued");
    expect(await server(user)).toEqual({ f: "Archive INBOX", g: "INBOX" });
    await t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).execute();
    await patched("messageCopy", (orig, _self, args) => (copies++, orig(...args)), () => runNextJob(noMove));
    expect(copies).toBe(1);
    expect(await server(user)).toEqual({ f: "Archive", g: "INBOX" });
    expect(await cache(account.mailboxId)).toEqual({ f: "Archive", g: "INBOX" });
  });

  it("neither MOVE nor UIDPLUS: refused for good, the message goes back to its place with its UID", async () => {
    const { user, account, deps } = await setup("m013e", ["h"]);
    await move(account, "h", "INBOX", "Trash");
    await runNextJob({ ...deps, connect: without("MOVE", "UIDPLUS") });
    expect(await jobState(account)).toEqual({ state: "failed", last_error_code: "move_unsupported" });
    expect(await cache(account.mailboxId)).toEqual({ h: "INBOX" });
    expect(await server(user)).toEqual({ h: "INBOX" });
    expect(await pending(account)).toEqual([]);
    const flags = await t.db.selectFrom("folders").select(["path", "full_diff_requested_at"]).where("mailbox_id", "=", account.mailboxId).where("path", "in", ["INBOX", "Trash"]).execute();
    expect(flags.every((f) => f.full_diff_requested_at !== null)).toBe(true);
  });

  it("a MOVE refused until the last attempt is reverted", async () => {
    const { user, account, deps } = await setup("m013f", ["i"]);
    await move(account, "i", "INBOX", "Archive");
    await t.db.updateTable("mail_jobs").set({ attempts: MAX_ATTEMPTS - 1 }).where("mailbox_id", "=", account.mailboxId).execute();
    await patched("messageMove", async () => false, () => runNextJob(deps));
    expect((await jobState(account)).state).toBe("failed");
    expect(await cache(account.mailboxId)).toEqual({ i: "INBOX" });
    expect(await server(user)).toEqual({ i: "INBOX" });
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ i: "INBOX" });
  });

  it("a target folder purged before the write-back gives the message back to its source", async () => {
    const { account } = await setup("m013g", ["j"]);
    await move(account, "j", "INBOX", "Archive");
    const archive = await folderId(account, "Archive");
    await t.db.transaction().execute((trx) => detachFolders(trx, account, [archive], "folders"));
    expect(await cache(account.mailboxId)).toEqual({ j: "INBOX" });
    expect(await pending(account)).toEqual([]);
  });

  it("a star given after the archive, before the write-back, reaches the server on the moved message", async () => {
    const { user, account, deps } = await setup("m013h", ["k"]);
    await move(account, "k", "INBOX", "Archive");
    const loc = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("folder_id", "=", await folderId(account, "Archive")).executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag: "\\Flagged", value: true }]));
    expect(await runNextJob(deps)).toBe(true); // the move; it queues the flag write-back
    expect(await runNextJob(deps)).toBe(true); // the flag
    const c = await connectImap(user);
    try {
      const lock = await c.getMailboxLock("Archive", { readOnly: true });
      try {
        const msgs = [];
        for await (const m of c.fetch("1:*", { flags: true }, { uid: true })) msgs.push([...(m.flags ?? [])].includes("\\Flagged"));
        expect(msgs).toEqual([true]);
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    expect(await t.db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
  });

  const due = (account: MailboxAccount) => t.db.updateTable("mail_jobs").set({ run_after: new Date() }).where("mailbox_id", "=", account.mailboxId).where("state", "=", "queued").execute();
  const serverFlag = async (user: string, path: string) => {
    const c = await connectImap(user);
    try {
      const lock = await c.getMailboxLock(path, { readOnly: true });
      try {
        const out: string[] = [];
        for await (const m of c.fetch("1:*", { flags: true }, { uid: true })) out.push([...(m.flags ?? [])].filter((f) => f === "\\Seen" || f === "\\Flagged").sort().join(" "));
        return out;
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
  };

  it("review round 1: without MOVE, a revert after the COPY keeps the copy and gives back the source; no duplicate after syncs", async () => {
    const { user, account, deps } = await setup("m013i", ["l"]);
    await move(account, "l", "INBOX", "Archive");
    await t.db.updateTable("mail_jobs").set({ attempts: MAX_ATTEMPTS - 1 }).where("mailbox_id", "=", account.mailboxId).execute();
    await patched("messageDelete", async () => false, () => runNextJob({ ...deps, connect: without("MOVE") }));
    expect((await jobState(account)).state).toBe("failed");
    expect(await server(user)).toEqual({ l: "Archive INBOX" });
    expect(await cache(account.mailboxId)).toEqual({ l: "Archive INBOX" });
    expect(await pending(account)).toEqual([]);
    await syncMailboxIncremental(deps, account.mailboxId);
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ l: "Archive INBOX" });
  });

  it("review round 1: without MOVE, undone while the COPY runs: the source goes, the copy comes back; nothing lost or doubled", async () => {
    const { user, account, deps } = await setup("m013j", ["m", "n", "o"]);
    await move(account, "n", "INBOX", "Archive");
    await move(account, "o", "INBOX", "Archive");
    await runNextJob(deps); // Archive holds two messages already: the copy's UID differs from the source's
    await move(account, "m", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    await patched(
      "messageCopy",
      async (orig, _self, args) => {
        const res = await orig(...args);
        await move(account, "m", "Archive", "INBOX"); // undo, during the command
        return res;
      },
      () => runNextJob(noMove),
    );
    await due(account);
    while (await runNextJob(noMove));
    expect(await server(user)).toEqual({ m: "INBOX", n: "Archive", o: "Archive" });
    expect(await cache(account.mailboxId)).toEqual({ m: "INBOX", n: "Archive", o: "Archive" });
    expect(await pending(account)).toEqual([]);
  });

  it("review round 1: a move cancelled before the write-back re-reads the source (changes made on the server meanwhile)", async () => {
    const { user, account, deps } = await setup("m013k", ["p", "q"]);
    await syncMailboxIncremental(deps, account.mailboxId); // a HIGHESTMODSEQ is stored: later passes use QRESYNC
    await move(account, "p", "INBOX", "Archive");
    await move(account, "q", "INBOX", "Archive");
    const c = await connectImap(user);
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageFlagsAdd({ header: { "message-id": "p@dt-mail.test" } }, ["\\Seen"]);
        await c.messageDelete({ header: { "message-id": "q@dt-mail.test" } });
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    await syncMailboxIncremental(deps, account.mailboxId);
    await move(account, "p", "Archive", "INBOX");
    await move(account, "q", "Archive", "INBOX");
    await runNextJob(deps);
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ p: "INBOX" });
    const seen = await t.db.selectFrom("message_locations").select("seen").where("folder_id", "=", await folderId(account, "INBOX")).execute();
    expect(seen).toEqual([{ seen: true }]);
  });

  it("review round 1: a flag set on a placeholder still reaches the server when the move is refused for good", async () => {
    const { user, account, deps } = await setup("m013l", ["r"]);
    await move(account, "r", "INBOX", "Trash");
    const loc = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("folder_id", "=", await folderId(account, "Trash")).executeTakeFirstOrThrow();
    await t.db.transaction().execute(async (trx) => {
      await applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag: "\\Flagged", value: true }]);
      await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: "writeback.flags", payload: {}, dedupeKey: `flags:${account.mailboxId}`, runAfter: new Date(Date.now() - 60_000) });
    });
    const bare = { ...deps, connect: without("MOVE", "UIDPLUS") };
    expect(await runNextJob(bare)).toBe(true); // the flag job: skips the placeholder
    expect(await runNextJob(bare)).toBe(true); // the move: refused for good, reverted, the flag job queued again
    expect(await runNextJob(bare)).toBe(true);
    expect(await serverFlag(user, "INBOX")).toEqual(["\\Flagged"]);
    expect(await t.db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
  });

  it("review round 1: a MOVE whose answer was lost is not repeated, keeps the message row and its pending flag", async () => {
    const { user, account, deps } = await setup("m013m", ["s"]);
    const before = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).id;
    await move(account, "s", "INBOX", "Archive");
    const loc = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("message_id", "=", before).executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag: "\\Flagged", value: true }]));
    await patched(
      "messageMove",
      async (orig, _self, args) => {
        await orig(...args);
        throw new Error("answer lost");
      },
      () => runNextJob(deps),
    );
    expect(await server(user)).toEqual({ s: "Archive" });
    await due(account);
    while (await runNextJob(deps));
    expect(await server(user)).toEqual({ s: "Archive" });
    expect(await cache(account.mailboxId)).toEqual({ s: "Archive" });
    expect((await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).execute()).map((m) => m.id)).toEqual([before]);
    expect(await serverFlag(user, "Archive")).toEqual(["\\Flagged"]);
  });

  it("review round 1: a COPY whose answer was lost is not repeated (one copy on the server)", async () => {
    const { user, account, deps } = await setup("m013n", ["u"]);
    await move(account, "u", "INBOX", "Archive");
    const noMove = { ...deps, connect: without("MOVE") };
    await patched(
      "messageCopy",
      async (orig, _self, args) => {
        await orig(...args);
        return false;
      },
      () => runNextJob(noMove),
    );
    expect(await server(user)).toEqual({ u: "Archive INBOX" });
    await due(account);
    while (await runNextJob(noMove));
    expect(await server(user)).toEqual({ u: "Archive" });
    expect(await cache(account.mailboxId)).toEqual({ u: "Archive" });
  });

  it("review round 1: a location the sync read again where a pending move starts is not moved twice (no unique violation)", async () => {
    const { account } = await setup("m013o", ["v"]);
    await move(account, "v", "INBOX", "Archive");
    const row = await t.db.selectFrom("pending_moves").select(["from_folder_id", "from_uid", "message_id"]).where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow();
    await t.db.insertInto("message_locations").values({ folder_id: row.from_folder_id, uid: row.from_uid, tenant_id: account.tenantId, message_id: row.message_id }).execute();
    const junk = await folderId(account, "Junk");
    const again = await t.db.transaction().execute((trx) => applyLocalMoves(trx, account, [{ folderId: row.from_folder_id, uid: String(row.from_uid), toFolderId: junk }]));
    expect(again).toEqual([]);
    expect(await pending(account)).toHaveLength(1);
  });
});

