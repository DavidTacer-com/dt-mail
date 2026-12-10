import { randomUUID } from "node:crypto";
import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markBodyFailed, markBodyRetry } from "./bodies/store.js";
import { syncBodies } from "./bodies/sync.js";
import { ENVELOPE_QUERY, envelopeRow } from "./envelopes/parse.js";
import { beginFolderPass, storeEnvelopeBatch } from "./envelopes/store.js";
import { syncEnvelopes } from "./envelopes/sync.js";
import { saveFolders } from "./folders/store.js";
import { syncFolders } from "./folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "./mailbox/account.js";
import { freshUser, testAccount } from "./sync.test-util.js";
import { threadMessages } from "./threads/assign.js";

// Change records for GET /api/v1/sync written by the sync engine (TASK-031): every visible change of a message,
// thread or folder, for the mailbox's user, in the transaction of the data change.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const deps = (account: MailboxAccount) => ({ db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} });

async function syncedFixture(prefix: string) {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    await c.mailboxCreate("Projects/Alpha");
    for (const m of buildFixtureMailbox(FIXTURE_USERS[0])) await c.append(m.folder, m.raw, m.flags, m.date);
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  // Another user's mailbox in the same database: none of its records may show up for this one.
  const userId = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow()).user_id;
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
  return { account, userId };
}

type Op = "upsert" | "delete";
async function changesOf(userId: string, afterSeq = "0") {
  return t.db.selectFrom("changes").select(["seq", "entity", "entity_id", "op"]).where("user_id", "=", userId).where("seq", ">", afterSeq).orderBy("seq").execute();
}
const idsOf = (rows: { entity: string; entity_id: string; op: string }[], entity: string, op: Op) =>
  new Set(rows.filter((r) => r.entity === entity && r.op === op).map((r) => r.entity_id));
const lastSeq = async (userId: string) => (await changesOf(userId)).at(-1)?.seq ?? "0";

describe("change records of the sync engine", () => {
  it("an initial sync records every folder, thread and message of the mailbox for its user, and nothing on a no-op run", async () => {
    const { account, userId } = await syncedFixture("c031a");
    const rows = await changesOf(userId);
    const has = async (table: "folders" | "threads" | "messages") =>
      new Set((await t.db.selectFrom(table).select("id").where("mailbox_id", "=", account.mailboxId).execute()).map((r) => r.id));
    expect(idsOf(rows, "label", "upsert")).toEqual(await has("folders"));
    expect(idsOf(rows, "thread", "upsert")).toEqual(await has("threads"));
    expect(idsOf(rows, "message", "upsert")).toEqual(await has("messages"));
    expect(rows.some((r) => r.op === "delete")).toBe(false);
    const all = await t.db.selectFrom("changes").select(["user_id"]).distinct().execute();
    expect(all.filter((r) => r.user_id === userId)).toHaveLength(1);

    // Nothing changed on the server: no records.
    const before = await lastSeq(userId);
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    expect(await changesOf(userId, before)).toEqual([]);
  });

  it("a stored body records its message and thread; a failed fetch records the message", async () => {
    const { account, userId } = await syncedFixture("c031b");
    const before = await lastSeq(userId);
    const result = await syncBodies(deps(account), account.mailboxId, { now: new Date("2026-11-27T12:00:00Z"), days: 3650 });
    expect(result.fetched).toBeGreaterThan(0);
    const rows = await changesOf(userId, before);
    const fetched = await t.db.selectFrom("messages").select(["id", "thread_id"]).where("mailbox_id", "=", account.mailboxId).where("body_state", "=", "fetched").execute();
    expect(idsOf(rows, "message", "upsert")).toEqual(new Set(fetched.map((m) => m.id)));
    expect(idsOf(rows, "thread", "upsert")).toEqual(new Set(fetched.map((m) => m.thread_id!)));

    const victim = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).where("body_state", "=", "pending").executeTakeFirst()) ??
      (await t.db.updateTable("messages").set({ body_state: "pending" }).where("id", "=", fetched[0]!.id).returning("id").executeTakeFirstOrThrow());
    const mid = await lastSeq(userId);
    await markBodyFailed(t.db, account, victim.id, "gone");
    expect((await changesOf(userId, mid)).map((r) => [r.entity, r.entity_id, r.op])).toEqual([["message", victim.id, "upsert"]]);
    // Already failed, or fetched: nothing visible changes, nothing recorded.
    const end = await lastSeq(userId);
    await markBodyFailed(t.db, account, victim.id, "gone");
    await t.db.updateTable("messages").set({ body_state: "fetched" }).where("id", "=", victim.id).execute();
    await markBodyFailed(t.db, account, victim.id, "gone");
    expect(await changesOf(userId, end)).toEqual([]);

    // A transient failure that uses the last attempt becomes failed: recorded; one that stays pending: not.
    await t.db.updateTable("messages").set({ body_state: "pending", body_attempts: 1 }).where("id", "=", victim.id).execute();
    const retry = await lastSeq(userId);
    await markBodyRetry(t.db, account, victim.id, "imap:UNAVAILABLE", 3);
    expect(await changesOf(userId, retry)).toEqual([]);
    await t.db.updateTable("messages").set({ body_attempts: 3 }).where("id", "=", victim.id).execute();
    await markBodyRetry(t.db, account, victim.id, "imap:UNAVAILABLE", 3);
    expect((await changesOf(userId, retry)).map((r) => [r.entity, r.entity_id, r.op])).toEqual([["message", victim.id, "upsert"]]);

    // An unthreaded message (threading failed or not run yet) gets no record for its body or failure.
    await t.db.updateTable("messages").set({ thread_id: null, body_state: "pending" }).where("id", "=", victim.id).execute();
    const hidden = await lastSeq(userId);
    await markBodyFailed(t.db, account, victim.id, "gone");
    await t.db.updateTable("messages").set({ body_state: "pending" }).where("id", "=", victim.id).execute();
    expect((await syncBodies(deps(account), account.mailboxId, { messageIds: [victim.id] })).fetched).toBe(1);
    expect(await changesOf(userId, hidden)).toEqual([]);
  });

  it("a batch that changes flags of threaded messages records them and their threads; nothing for the batch's new messages", async () => {
    const { account, userId } = await syncedFixture("c031e");
    const inbox = await t.db.selectFrom("folders").select(["id", "uidvalidity"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    const c = await connectImap(account.username);
    let rows;
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageFlagsAdd("1", ["\\Flagged"], { uid: true });
        rows = [];
        for await (const m of c.fetch("1", ENVELOPE_QUERY, { uid: true })) rows.push(envelopeRow(m));
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    const before = await lastSeq(userId);
    const res = await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows, 1);
    const msg = await t.db.selectFrom("messages").select(["id", "thread_id", "flagged"]).where("id", "=", res.messageIds[0]!).executeTakeFirstOrThrow();
    expect(msg.flagged).toBe(true);
    const recorded = (await changesOf(userId, before)).map((r) => [r.entity, r.entity_id, r.op]);
    expect(recorded).toEqual([
      ["thread", msg.thread_id, "upsert"],
      ["message", msg.id, "upsert"],
    ]);
    // The thread was refreshed in the same transaction: the record describes the committed state.
    expect((await t.db.selectFrom("threads").select("flagged").where("id", "=", msg.thread_id!).executeTakeFirstOrThrow()).flagged).toBe(true);
    // The same batch stored again (resume after a crash): nothing changed, nothing recorded.
    const same = await lastSeq(userId);
    await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows, 1);
    expect(await changesOf(userId, same)).toEqual([]);
    // An unthreaded message (as right after its first store) gets no record from the batch, even when it changes.
    await t.db.updateTable("messages").set({ thread_id: null }).where("id", "=", msg.id).execute();
    const mid = await lastSeq(userId);
    await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows.map((r) => ({ ...r, seen: !r.seen })), 1);
    expect(await changesOf(userId, mid)).toEqual([]);
  });

  it("a UIDVALIDITY reset records the deleted messages and threads (and upserts the threads that keep messages)", async () => {
    const { account, userId } = await syncedFixture("c031c");
    const inbox = await t.db.selectFrom("folders").select(["id", "uidnext"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    const onlyInbox = await sql<{ id: string; thread_id: string }>`
      select m.id, m.thread_id from messages m where m.mailbox_id = ${account.mailboxId}
        and exists (select 1 from message_locations l where l.message_id = m.id and l.folder_id = ${inbox.id})
        and not exists (select 1 from message_locations l where l.message_id = m.id and l.folder_id <> ${inbox.id})`.execute(t.db);
    const before = await lastSeq(userId);
    const res = await beginFolderPass(t.db, account, inbox.id, { uidvalidity: "4242", uidnext: inbox.uidnext!, highestmodseq: null });
    expect(res.reset).toBe(true);
    const rows = await changesOf(userId, before);
    expect(idsOf(rows, "message", "delete")).toEqual(new Set(onlyInbox.rows.map((r) => r.id)));
    const left = new Set((await t.db.selectFrom("threads").select("id").where("mailbox_id", "=", account.mailboxId).execute()).map((r) => r.id));
    const deletedThreads = idsOf(rows, "thread", "delete");
    expect(deletedThreads.size).toBeGreaterThan(0);
    for (const id of deletedThreads) expect(left.has(id)).toBe(false);
    for (const id of idsOf(rows, "thread", "upsert")) expect(left.has(id)).toBe(true);
    // The conversation that spans INBOX and Sent keeps its Sent message: upserted, not deleted.
    expect(idsOf(rows, "thread", "upsert").size).toBeGreaterThan(0);
  });

  it("a merge records the merged thread's delete and every message that moved", async () => {
    const mailboxId = await createTestMailbox(t.db);
    const mb = { tenantId: (await t.db.selectFrom("mailboxes").select("tenant_id").where("id", "=", mailboxId).executeTakeFirstOrThrow()).tenant_id, mailboxId };
    const userId = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow()).user_id;
    const insert = async (id: string, at: number, refs: string[], subject: string) =>
      (
        await t.db
          .insertInto("messages")
          .values({ tenant_id: mb.tenantId, mailbox_id: mailboxId, identity_key: `m:${id}`, message_id_hdr: id, references: refs, in_reply_to: refs.at(-1) ?? null, subject, received_at: new Date(Date.UTC(2026, 9, 1 + at)), size: 1 })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const a = await insert("a@t", 0, [], "Plan");
    const c = await insert("c@t", 2, ["b@t"], "Other");
    await threadMessages(t.db, mb);
    const threadOf = async (id: string) => (await t.db.selectFrom("messages").select("thread_id").where("id", "=", id).executeTakeFirstOrThrow()).thread_id!;
    const [aThread, cThread] = [await threadOf(a), await threadOf(c)];
    expect(aThread).not.toBe(cThread);
    const before = await lastSeq(userId);
    const b = await insert("b@t", 1, ["a@t"], "Re: Plan");
    expect(await threadMessages(t.db, mb)).toEqual({ threaded: 1, merged: 1 });
    const rows = await changesOf(userId, before);
    const survivor = (await t.db.selectFrom("threads").select("id").where("mailbox_id", "=", mailboxId).executeTakeFirstOrThrow()).id;
    // Merged into the older thread (both were created in one transaction here, so the tie goes by id).
    const [gone, moved] = survivor === aThread ? [cThread, c] : [aThread, a];
    expect(idsOf(rows, "thread", "delete")).toEqual(new Set([gone]));
    expect(idsOf(rows, "message", "upsert")).toEqual(new Set([b, moved]));
    expect(idsOf(rows, "thread", "upsert")).toEqual(new Set([survivor]));
  });

  it("folders: a vanished folder is upserted (missing), a purged one deleted, threads in it are upserted", async () => {
    const { account, userId } = await syncedFixture("c031d");
    const listed = await t.db.selectFrom("folders").selectAll().where("mailbox_id", "=", account.mailboxId).execute();
    const sent = listed.find((f) => f.special_use === "sent")!;
    const keep = listed
      .filter((f) => f.id !== sent.id)
      .map((f) => ({ path: f.path, name: f.name, parentPath: f.parent_path, delimiter: f.delimiter, specialUse: f.special_use, specialUseSource: f.special_use_source, specialUseSecondary: f.special_use_secondary, subscribed: f.subscribed, selectable: f.selectable }));
    const sentThreads = await sql<{ thread_id: string }>`select distinct m.thread_id from message_locations l join messages m on m.id = l.message_id where l.folder_id = ${sent.id}`.execute(t.db);
    const before = await lastSeq(userId);
    const now = new Date();
    await saveFolders(t.db, account, keep, { now });
    let rows = await changesOf(userId, before);
    expect(idsOf(rows, "label", "upsert")).toEqual(new Set([sent.id]));
    expect(idsOf(rows, "thread", "upsert")).toEqual(new Set(sentThreads.rows.map((r) => r.thread_id)));
    const mid = await lastSeq(userId);
    await saveFolders(t.db, account, keep, { now: new Date(now.getTime() + 11 * 60_000) });
    rows = await changesOf(userId, mid);
    expect(idsOf(rows, "label", "delete")).toEqual(new Set([sent.id]));
  });

  it("X-DT-Draft-Id links a message to an existing draft of the same mailbox only (TASK-031-3)", async () => {
    const user = freshUser("c031f");
    const [own, foreign, unknown, notDraft] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const raw = (id: string, draft: string) =>
      `From: me@dt-mail.test\r\nSubject: Draft ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\nX-DT-Draft-Id: ${draft}\r\n\r\nBody\r\n`;
    const c = await connectImap(user);
    try {
      await c.append("INBOX", raw("own", own.toUpperCase()), ["\\Draft"]);
      await c.append("INBOX", raw("foreign", foreign), ["\\Draft"]);
      await c.append("INBOX", raw("unknown", unknown), ["\\Draft"]);
      // A sent copy that still carries the header: never linked (no \Draft flag).
      await c.append("INBOX", raw("sent", notDraft), ["\\Seen"]);
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const userId = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow()).user_id;
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    const links = async () =>
      Object.fromEntries(
        (await t.db.selectFrom("messages").select(["message_id_hdr", "draft_id"]).where("mailbox_id", "=", account.mailboxId).execute()).map((r) => [r.message_id_hdr, r.draft_id]),
      );
    // No draft rows yet: nothing is linked.
    const none = { "own@dt-mail.test": null, "foreign@dt-mail.test": null, "unknown@dt-mail.test": null, "sent@dt-mail.test": null };
    expect(await links()).toEqual(none);

    const other = await createTestMailbox(t.db);
    const ownerOf = async (mb: string) => (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id;
    await t.db
      .insertInto("drafts")
      .values([
        { id: own, tenant_id: account.tenantId, user_id: userId, mailbox_id: account.mailboxId },
        { id: notDraft, tenant_id: account.tenantId, user_id: userId, mailbox_id: account.mailboxId },
        { id: foreign, tenant_id: account.tenantId, user_id: await ownerOf(other), mailbox_id: other },
      ])
      .execute();
    const inbox = await t.db.selectFrom("folders").select(["id", "uidvalidity"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    const c2 = await connectImap(user);
    const rows = [];
    try {
      const lock = await c2.getMailboxLock("INBOX", { readOnly: true });
      try {
        for await (const m of c2.fetch("1:*", ENVELOPE_QUERY, { uid: true })) rows.push(envelopeRow(m));
      } finally {
        lock.release();
      }
    } finally {
      await c2.logout();
    }
    const before = await lastSeq(userId);
    await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows, 1);
    expect(await links()).toEqual({ ...none, "own@dt-mail.test": own });
    const ownId = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).where("message_id_hdr", "=", "own@dt-mail.test").executeTakeFirstOrThrow()).id;
    expect(idsOf(await changesOf(userId, before), "message", "upsert")).toEqual(new Set([ownId]));
    // Stored again: the link is unchanged, nothing recorded.
    const again = await lastSeq(userId);
    await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: inbox.uidvalidity! }, rows, 1);
    expect(await changesOf(userId, again)).toEqual([]);
    // Deleting the draft clears only the link (FK on delete set null (draft_id)).
    await t.db.deleteFrom("drafts").where("id", "=", own).execute();
    expect(await links()).toEqual(none);
  });
});
