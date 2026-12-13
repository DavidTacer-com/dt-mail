import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { clearStaleNudges, dismissNudges, nudgeCandidates, storeNudgeVerdicts } from "./reply-nudges.js";
import { DEFAULT_TENANT_ID } from "./schema.js";

// TASK-064 (ADR-082): which own sent messages become reply reminders, once each; clearing and dismissing. Synthetic rows
// as the sync stores them (no mail content).

let t: TestDatabase;
let uid = 1;
const DAY = 86_400_000;

interface Box {
  mailboxId: string;
  userId: string;
  inbox: string;
  sent: string;
  trash: string;
  junk: string;
}

async function box(): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const folder = async (path: string, role: "inbox" | "sent" | "trash" | "junk") =>
    (
      await t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  return { mailboxId, userId: user_id, inbox: await folder("INBOX", "inbox"), sent: await folder("Sent", "sent"), trash: await folder("Trash", "trash"), junk: await folder("Junk", "junk") };
}

/** A conversation of messages `daysAgo` old, each in the given folders; the thread's list time is its newest non-draft. */
async function conversation(b: Box, msgs: { daysAgo: number; in: string[]; draft?: boolean }[]) {
  const last = Math.min(...msgs.filter((m) => !m.draft).map((m) => m.daysAgo));
  const th = await t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: b.mailboxId, last_message_at: new Date(Date.now() - last * DAY), message_count: msgs.length })
    .returning("id")
    .executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const m of msgs) {
    const row = await t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: b.mailboxId,
        identity_key: `m:${randomUUID()}`,
        received_at: new Date(Date.now() - m.daysAgo * DAY),
        size: 1,
        thread_id: th.id,
        draft: m.draft ?? false,
        to_addrs: JSON.stringify([{ name: "", address: "ana@example.org" }]),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(row.id);
    for (const f of m.in) await t.db.insertInto("message_locations").values({ folder_id: f, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id }).execute();
  }
  return { threadId: th.id, messageIds: ids, last: ids[ids.length - 1]! };
}

const candidateIds = async () => new Set((await nudgeCandidates(t.db)).map((c) => c.message_id));
const stateOf = async (messageId: string) => (await t.db.selectFrom("reply_nudges").select(["state", "reason"]).where("message_id", "=", messageId).executeTakeFirst()) ?? null;

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

describe("nudgeCandidates", () => {
  it("takes the user's own newest message once it is due, within the grace window", async () => {
    const b = await box();
    const due = await conversation(b, [{ daysAgo: 4, in: [b.inbox] }, { daysAgo: 3.1, in: [b.sent] }]);
    const notYet = await conversation(b, [{ daysAgo: 2.5, in: [b.sent] }]);
    const tooOld = await conversation(b, [{ daysAgo: 5.5, in: [b.sent] }]);
    const answered = await conversation(b, [{ daysAgo: 4, in: [b.sent] }, { daysAgo: 3.5, in: [b.inbox] }]);
    const received = await conversation(b, [{ daysAgo: 3.5, in: [b.inbox] }]);
    // A draft after the sent message does not count as an answer and is never a candidate.
    const withDraft = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }, { daysAgo: 0.1, in: [b.inbox], draft: true }]);
    const ids = await candidateIds();
    expect(ids.has(due.last)).toBe(true);
    expect(ids.has(withDraft.messageIds[0]!)).toBe(true);
    for (const m of [notYet.last, tooOld.last, ...answered.messageIds, received.last, withDraft.last]) expect(ids.has(m)).toBe(false);
    const row = (await nudgeCandidates(t.db)).find((c) => c.message_id === due.last)!;
    expect(row).toMatchObject({ user_id: b.userId, mailbox_id: b.mailboxId, thread_id: due.threadId, answered_from: [] });
  });

  it("follows the user's setting: 7 days, and none when off", async () => {
    const b = await box();
    const c = await conversation(b, [{ daysAgo: 4, in: [b.sent] }]);
    expect((await candidateIds()).has(c.last)).toBe(true);
    await t.db.updateTable("users").set({ nudge_days: 7 }).where("id", "=", b.userId).execute();
    expect((await candidateIds()).has(c.last)).toBe(false);
    const week = await conversation(b, [{ daysAgo: 7.5, in: [b.sent] }]);
    expect((await candidateIds()).has(week.last)).toBe(true);
    await t.db.updateTable("users").set({ nudge_days: 0 }).where("id", "=", b.userId).execute();
    expect((await candidateIds()).has(week.last)).toBe(false);
  });

  it("never a conversation with a message in Trash or Spam, nor a paused mailbox", async () => {
    const b = await box();
    const trashed = await conversation(b, [{ daysAgo: 3.5, in: [b.trash] }]);
    const spam = await conversation(b, [{ daysAgo: 4, in: [b.junk] }, { daysAgo: 3.5, in: [b.sent] }]);
    const ids = await candidateIds();
    expect(ids.has(trashed.last)).toBe(false);
    expect(ids.has(spam.last)).toBe(false);
    const p = await box();
    const paused = await conversation(p, [{ daysAgo: 3.5, in: [p.sent] }]);
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", p.mailboxId).execute();
    expect((await candidateIds()).has(paused.last)).toBe(false);
  });

  it("the rejected values of the setting are refused by the database", async () => {
    const b = await box();
    await expect(t.db.updateTable("users").set({ nudge_days: 4 }).where("id", "=", b.userId).execute()).rejects.toThrow(/users_nudge_days_check/);
  });
});

describe("storeNudgeVerdicts, clearStaleNudges, dismissNudges", () => {
  it("stores one row per message (active or skipped), records a thread change for active ones, never twice", async () => {
    const b = await box();
    const shown = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    const skipped = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    const all = await nudgeCandidates(t.db);
    const mine = all.filter((c) => c.user_id === b.userId);
    const verdicts = mine.map((c) => ({ candidate: c, reason: c.message_id === skipped.last ? ("self" as const) : null }));
    expect(await storeNudgeVerdicts(t.db, verdicts)).toEqual({ active: 1, skipped: 1 });
    expect(await stateOf(shown.last)).toEqual({ state: "active", reason: null });
    expect(await stateOf(skipped.last)).toEqual({ state: "skipped", reason: "self" });
    const changes = await t.db.selectFrom("changes").select(["entity", "entity_id"]).where("user_id", "=", b.userId).execute();
    expect(changes).toEqual([{ entity: "thread", entity_id: shown.threadId }]);
    // Judged: no longer a candidate; storing again (another worker) changes nothing.
    expect((await candidateIds()).has(shown.last)).toBe(false);
    expect(await storeNudgeVerdicts(t.db, verdicts)).toEqual({ active: 0, skipped: 0 });
  });

  it("clears an active reminder when an answer comes, the conversation goes to Trash, reminders go off, or it ages out", async () => {
    const b = await box();
    const answered = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    const trashed = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    const old = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    const kept = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    await storeNudgeVerdicts(t.db, (await nudgeCandidates(t.db)).filter((c) => c.user_id === b.userId).map((candidate) => ({ candidate, reason: null })));
    const reply = await t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: b.mailboxId, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1, thread_id: answered.threadId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db.insertInto("message_locations").values({ folder_id: b.inbox, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: reply.id }).execute();
    await t.db.updateTable("message_locations").set({ folder_id: b.trash }).where("message_id", "=", trashed.last).execute();
    await sql`update reply_nudges set due_at = now() - interval '15 days' where message_id = ${old.last}`.execute(t.db);
    await t.db.deleteFrom("changes").where("user_id", "=", b.userId).execute();
    expect(await clearStaleNudges(t.db)).toBe(3);
    for (const m of [answered.last, trashed.last, old.last]) expect((await stateOf(m))?.state).toBe("cleared");
    expect((await stateOf(kept.last))?.state).toBe("active");
    const changed = (await t.db.selectFrom("changes").select("entity_id").where("user_id", "=", b.userId).execute()).map((r) => r.entity_id).sort();
    expect(changed).toEqual([answered.threadId, trashed.threadId, old.threadId].sort());
    // A cleared reminder never comes back, even when the answer goes away.
    await t.db.deleteFrom("messages").where("id", "=", reply.id).execute();
    expect((await candidateIds()).has(answered.last)).toBe(false);
    await t.db.updateTable("users").set({ nudge_days: 0 }).where("id", "=", b.userId).execute();
    expect(await clearStaleNudges(t.db)).toBe(1);
    expect((await stateOf(kept.last))?.state).toBe("cleared");
  });

  it("dismisses only the caller's own active reminders, by thread or all", async () => {
    const a = await box();
    const b = await box();
    const ca = await conversation(a, [{ daysAgo: 3.5, in: [a.sent] }]);
    const ca2 = await conversation(a, [{ daysAgo: 3.5, in: [a.sent] }]);
    const cb = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    await storeNudgeVerdicts(t.db, (await nudgeCandidates(t.db)).filter((c) => c.user_id === a.userId || c.user_id === b.userId).map((candidate) => ({ candidate, reason: null })));
    // Another user's thread id: nothing happens.
    expect(await dismissNudges(t.db, { tenantId: DEFAULT_TENANT_ID, userId: a.userId }, { threadIds: [cb.threadId] })).toEqual([]);
    expect((await stateOf(cb.last))?.state).toBe("active");
    expect(await dismissNudges(t.db, { tenantId: DEFAULT_TENANT_ID, userId: a.userId }, { threadIds: [ca.threadId] })).toEqual([ca.threadId]);
    expect((await stateOf(ca.last))?.state).toBe("dismissed");
    expect(await dismissNudges(t.db, { tenantId: DEFAULT_TENANT_ID, userId: a.userId }, "all", "cleared")).toEqual([ca2.threadId]);
    expect((await stateOf(ca2.last))?.state).toBe("cleared");
    expect((await stateOf(cb.last))?.state).toBe("active");
  });

  it("goes with the message", async () => {
    const b = await box();
    const c = await conversation(b, [{ daysAgo: 3.5, in: [b.sent] }]);
    await storeNudgeVerdicts(t.db, (await nudgeCandidates(t.db)).filter((x) => x.user_id === b.userId).map((candidate) => ({ candidate, reason: null })));
    await t.db.deleteFrom("messages").where("id", "=", c.last).execute();
    expect(await stateOf(c.last)).toBeNull();
  });
});
