import { applyLocalFlagChanges, enqueueMailJob, migrateToLatest, sql, type FlagChange } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { ENVELOPE_QUERY, envelopeRow } from "../envelopes/parse.js";
import { storeEnvelopeBatch } from "../envelopes/store.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { advanceFolder } from "../envelopes/store.js";
import { claimNextJob, MAX_ATTEMPTS, RUNNING_LEASE_MS } from "./queue.js";
import { runNextJob } from "./runner.js";
import { STORE_CHUNK, WRITEBACK_FLAGS } from "./writeback.js";

// Flag write-back against Dovecot (TASK-013-1): a local change reaches the server through the job, the sync does not
// undo it meanwhile, and a write-back given up puts the cache back to the server's state. A second IMAP client checks.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string) => `From: ana@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody\r\n`;

/** runNextJob claims the oldest due job of any mailbox: jobs earlier tests left queued must not be picked instead. */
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
  const deps = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} };
  await syncFolders(deps, account.mailboxId);
  await syncEnvelopes(deps, account.mailboxId);
  return { user, account, deps };
}

/** Message-ID → flags on the server (second client). */
async function server(user: string): Promise<Record<string, string>> {
  const c = await connectImap(user);
  try {
    const lock = await c.getMailboxLock("INBOX", { readOnly: true });
    try {
      const out: Record<string, string> = {};
      for await (const m of c.fetch("1:*", { envelope: true, flags: true }, { uid: true })) {
        out[m.envelope!.messageId!.replace(/[<>]/g, "")] = [...(m.flags ?? [])].filter((f) => f === "\\Seen" || f === "\\Flagged").sort().join(" ");
      }
      return out;
    } finally {
      lock.release();
    }
  } finally {
    await c.logout();
  }
}

/** The same in the cache (INBOX locations). */
async function cache(mailboxId: string): Promise<Record<string, string>> {
  const rows = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["m.message_id_hdr", "l.seen", "l.flagged"])
    .where("f.mailbox_id", "=", mailboxId)
    .where("f.path", "=", "INBOX")
    .execute();
  return Object.fromEntries(rows.map((r) => [r.message_id_hdr!, [...(r.flagged ? ["\\Flagged"] : []), ...(r.seen ? ["\\Seen"] : [])].join(" ")]));
}

/** What the API's action does: local change + the write-back job, in one transaction. */
async function act(account: MailboxAccount, messageHdr: string, flag: FlagChange["flag"], value: boolean) {
  const loc = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["l.folder_id", "l.uid"])
    .where("m.mailbox_id", "=", account.mailboxId)
    .where("m.message_id_hdr", "=", `${messageHdr}@dt-mail.test`)
    .executeTakeFirstOrThrow();
  await t.db.transaction().execute(async (trx) => {
    await applyLocalFlagChanges(trx, account.tenantId, [{ folderId: loc.folder_id, uid: String(loc.uid), flag, value }]);
    await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${account.mailboxId}` });
  });
}

describe("flag write-back against Dovecot", () => {
  it("read and star reach the server; the sync before the write-back keeps the local change; afterwards both agree", async () => {
    const { user, account, deps } = await setup("w013a", ["a", "b"]);
    await act(account, "a", "\\Seen", true);
    await act(account, "b", "\\Flagged", true);
    // A sync pass before the job ran (full diff: it reads every flag from the server, which still has the old ones).
    const full = { ...deps, connect: async (a: MailboxAccount) => {
      const c = await connectMailbox(a, { qresync: false });
      for (const cap of ["QRESYNC", "CONDSTORE"]) c.capabilities.delete(cap);
      return c;
    } };
    await syncMailboxIncremental(full, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual({ "a@dt-mail.test": "\\Seen", "b@dt-mail.test": "\\Flagged" });
    expect(await server(user)).toEqual({ "a@dt-mail.test": "", "b@dt-mail.test": "" });

    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({ "a@dt-mail.test": "\\Seen", "b@dt-mail.test": "\\Flagged" });
    expect(await t.db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
    expect((await t.db.selectFrom("mail_jobs").select("state").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).state).toBe("done");
    await syncMailboxIncremental(deps, account.mailboxId);
    expect(await cache(account.mailboxId)).toEqual(await server(user));
  });

  it("removing flags; a change made while the job runs stays pending for the next job", async () => {
    const { user, account, deps } = await setup("w013b", ["c"]);
    await act(account, "c", "\\Seen", true);
    await runNextJob(deps);
    await act(account, "c", "\\Seen", false);
    // The user marks it read again while the STORE of "unread" is on the wire: that change must not be lost.
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageFlagsRemove: (...a: unknown[]) => Promise<boolean> };
    const orig = proto.messageFlagsRemove;
    proto.messageFlagsRemove = async function (this: unknown, ...args: unknown[]) {
      await act(account, "c", "\\Seen", true);
      return orig.apply(this, args);
    };
    try {
      await runNextJob(deps);
    } finally {
      proto.messageFlagsRemove = orig;
    }
    const left = await t.db.selectFrom("pending_flag_ops").select(["value"]).where("mailbox_id", "=", account.mailboxId).execute();
    expect(left).toEqual([{ value: true }]);
    await runNextJob(deps);
    expect(await server(user)).toEqual({ "c@dt-mail.test": "\\Seen" });
    expect(await cache(account.mailboxId)).toEqual({ "c@dt-mail.test": "\\Seen" });
  });

  it("a write-back given up after the last attempt reverts the cache to the server's state and forces a full diff", async () => {
    const { user, account, deps } = await setup("w013c", ["d"]);
    await act(account, "d", "\\Flagged", true);
    await t.db.updateTable("mail_jobs").set({ attempts: MAX_ATTEMPTS - 1 }).where("mailbox_id", "=", account.mailboxId).execute();
    // Every STORE answers NO (imapflow resolves false).
    const origAdd = (await import("imapflow")).ImapFlow.prototype.messageFlagsAdd;
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageFlagsAdd: unknown };
    proto.messageFlagsAdd = async () => false;
    try {
      await runNextJob(deps);
    } finally {
      proto.messageFlagsAdd = origAdd;
    }
    expect((await t.db.selectFrom("mail_jobs").select("state").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).state).toBe("failed");
    expect(await cache(account.mailboxId)).toEqual({ "d@dt-mail.test": "" });
    expect(await server(user)).toEqual({ "d@dt-mail.test": "" });
    expect(await t.db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
    const requested = async () => (await t.db.selectFrom("folders").select("full_diff_requested_at").where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow()).full_diff_requested_at;
    expect(await requested()).not.toBeNull();
    // The message's thread follows (flagged false again) and the next pass is a full diff that agrees with the server.
    const res = await syncMailboxIncremental(deps, account.mailboxId);
    expect(res.modes.full).toBe(1);
    expect(await cache(account.mailboxId)).toEqual(await server(user));
    expect(await requested()).toBeNull();
    expect((await syncMailboxIncremental(deps, account.mailboxId)).modes.full).toBe(0);
  });

  it("an envelope batch stored again (initial pass resumed) keeps a pending flag", async () => {
    const { user, account } = await setup("w013d", ["e"]);
    await act(account, "e", "\\Seen", true);
    const inbox = await t.db.selectFrom("folders").select(["id", "uidvalidity"]).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow();
    const c = await connectImap(user);
    const rows = [];
    try {
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        for await (const m of c.fetch("1:*", ENVELOPE_QUERY, { uid: true })) rows.push(envelopeRow(m));
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    expect(rows[0]!.seen).toBe(false);
    await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows, 1);
    expect(await cache(account.mailboxId)).toEqual({ "e@dt-mail.test": "\\Seen" });
  });

  it("a change queued while the job runs (dedupe twin) does not wedge the queue when the running job fails", async () => {
    const { user, account, deps } = await setup("w013e", ["f", "g"]);
    await act(account, "f", "\\Seen", true);
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageFlagsAdd: (...a: unknown[]) => Promise<boolean> };
    const orig = proto.messageFlagsAdd;
    // During the STORE the user acts again (a queued twin with the same dedupe key), then the STORE is refused.
    proto.messageFlagsAdd = async () => {
      await act(account, "g", "\\Seen", true);
      return false;
    };
    try {
      expect(await runNextJob(deps)).toBe(true);
    } finally {
      proto.messageFlagsAdd = orig;
    }
    const jobs = () => t.db.selectFrom("mail_jobs").select(["state", "last_error_code"]).where("mailbox_id", "=", account.mailboxId).orderBy("created_at").execute();
    expect(await jobs()).toEqual([
      { state: "done", last_error_code: "superseded" },
      { state: "queued", last_error_code: null },
    ]);
    // The twin carries both changes.
    expect(await runNextJob(deps)).toBe(true);
    expect(await server(user)).toEqual({ "f@dt-mail.test": "\\Seen", "g@dt-mail.test": "\\Seen" });

    // Lease recovery with a twin: a dead worker's running job is closed as superseded, claims keep working.
    await act(account, "f", "\\Flagged", true);
    const job = await claimNextJob(t.db, [WRITEBACK_FLAGS], [account.mailboxId]);
    expect(job).not.toBeNull();
    await act(account, "g", "\\Flagged", true);
    await t.db.updateTable("mail_jobs").set({ updated_at: new Date(Date.now() - RUNNING_LEASE_MS - 60_000) }).where("id", "=", job!.id).execute();
    expect(await runNextJob(deps)).toBe(true);
    expect((await t.db.selectFrom("mail_jobs").select("last_error_code").where("id", "=", job!.id).executeTakeFirstOrThrow()).last_error_code).toBe("superseded");
    expect(await server(user)).toEqual({ "f@dt-mail.test": "\\Flagged \\Seen", "g@dt-mail.test": "\\Flagged \\Seen" });
  });

  it("changes in a folder that went missing are reverted (not left standing) and force a full diff", async () => {
    const { account, deps } = await setup("w013f", ["h"]);
    await act(account, "h", "\\Seen", true);
    await t.db.updateTable("folders").set({ missing_since: new Date(), special_use: null, special_use_source: null }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").execute();
    expect(await runNextJob(deps)).toBe(true);
    expect(await cache(account.mailboxId)).toEqual({ "h@dt-mail.test": "" });
    expect(await t.db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).execute()).toEqual([]);
    const f = await t.db.selectFrom("folders").select("full_diff_requested_at").where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow();
    expect(f.full_diff_requested_at).not.toBeNull();
    const m = await t.db.selectFrom("messages").select("seen").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow();
    expect(m.seen).toBe(false);
  });

  it("a folder whose STORE fails does not hold back the other folders", async () => {
    await settleOtherJobs();
    const user = freshUser("w013g");
    const c = await connectImap(user);
    try {
      await c.mailboxCreate("Work");
      await c.append("INBOX", raw("i"));
      await c.append("Work", raw("j"));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const deps = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} };
    await syncFolders(deps, account.mailboxId);
    await syncEnvelopes(deps, account.mailboxId);
    await act(account, "i", "\\Seen", true);
    await act(account, "j", "\\Seen", true);
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageFlagsAdd: (this: { mailbox: { path: string } }, ...a: unknown[]) => Promise<boolean> };
    const orig = proto.messageFlagsAdd;
    proto.messageFlagsAdd = async function (this: { mailbox: { path: string } }, ...args: unknown[]) {
      return this.mailbox.path === "INBOX" ? false : orig.apply(this, args);
    };
    try {
      await runNextJob(deps);
    } finally {
      proto.messageFlagsAdd = orig;
    }
    // Work was written, INBOX is still pending and the job retries.
    const left = await t.db.selectFrom("pending_flag_ops as p").innerJoin("folders as f", "f.id", "p.folder_id").select("f.path").where("p.mailbox_id", "=", account.mailboxId).execute();
    expect(left).toEqual([{ path: "INBOX" }]);
    expect((await t.db.selectFrom("mail_jobs").select("state").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).state).toBe("queued");
    const s = await connectImap(user);
    try {
      expect(((await s.status("Work", { unseen: true })) as { unseen?: number }).unseen).toBe(0);
      expect(((await s.status("INBOX", { unseen: true })) as { unseen?: number }).unseen).toBe(1);
    } finally {
      await s.logout();
    }
  });

  it("a full-diff request made while a pass runs is not cleared by that pass", async () => {
    const { account } = await setup("w013h", ["k"]);
    const f = await t.db.selectFrom("folders").select(["id", "uidvalidity", "uidnext", sql<string>`clock_timestamp()::text`.as("now")]).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow();
    // The pass read request A; request B arrives (a revert) before the pass advances.
    await t.db.updateTable("folders").set({ full_diff_requested_at: sql`${f.now}::timestamptz` }).where("id", "=", f.id).execute();
    const read = (await t.db.selectFrom("folders").select(sql<string>`full_diff_requested_at::text`.as("v")).where("id", "=", f.id).executeTakeFirstOrThrow()).v;
    await t.db.updateTable("folders").set({ full_diff_requested_at: sql`clock_timestamp()` }).where("id", "=", f.id).execute();
    await advanceFolder(t.db, { id: f.id, uidvalidity: f.uidvalidity! }, { uidnext: f.uidnext!, highestmodseq: null }, { clearFullDiff: read });
    expect((await t.db.selectFrom("folders").select("full_diff_requested_at").where("id", "=", f.id).executeTakeFirstOrThrow()).full_diff_requested_at).not.toBeNull();
    // The request it read is cleared.
    const now = (await t.db.selectFrom("folders").select(sql<string>`full_diff_requested_at::text`.as("v")).where("id", "=", f.id).executeTakeFirstOrThrow()).v;
    await advanceFolder(t.db, { id: f.id, uidvalidity: f.uidvalidity! }, { uidnext: f.uidnext!, highestmodseq: null }, { clearFullDiff: now });
    expect((await t.db.selectFrom("folders").select("full_diff_requested_at").where("id", "=", f.id).executeTakeFirstOrThrow()).full_diff_requested_at).toBeNull();
  });

  it(`more than ${STORE_CHUNK} changes in one folder go out as bounded STOREs`, { timeout: 120_000 }, async () => {
    const n = STORE_CHUNK + 50;
    const { user, account, deps } = await setup("w013i", Array.from({ length: n }, (_, i) => `bulk${i}`));
    const locs = await t.db.selectFrom("message_locations as l").innerJoin("folders as f", "f.id", "l.folder_id").select(["l.folder_id", "l.uid"]).where("f.mailbox_id", "=", account.mailboxId).execute();
    expect(locs.length).toBe(n);
    await t.db.transaction().execute(async (trx) => {
      await applyLocalFlagChanges(trx, account.tenantId, locs.map((l) => ({ folderId: l.folder_id, uid: String(l.uid), flag: "\\Seen" as const, value: true })));
      await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${account.mailboxId}` });
    });
    const proto = (await import("imapflow")).ImapFlow.prototype as unknown as { messageFlagsAdd: (...a: unknown[]) => Promise<boolean> };
    const orig = proto.messageFlagsAdd;
    const sizes: number[] = [];
    proto.messageFlagsAdd = async function (this: unknown, ...args: unknown[]) {
      sizes.push((args[0] as number[]).length);
      return orig.apply(this, args);
    };
    try {
      await runNextJob(deps);
    } finally {
      proto.messageFlagsAdd = orig;
    }
    expect(sizes).toEqual([STORE_CHUNK, 50]);
    const s = await connectImap(user);
    try {
      expect(((await s.status("INBOX", { unseen: true })) as { unseen?: number }).unseen).toBe(0);
    } finally {
      await s.logout();
    }
  });
});
