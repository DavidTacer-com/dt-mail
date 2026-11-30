import { enqueueMailJob, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { runNextJob } from "../jobs/runner.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { PAUSED_PURGE_AFTER_MS, purgePausedMailboxes } from "./purge.js";

// Paused attachments (TASK-023-3, ADR-048, Owner 2026-11-28): a further mailbox paused by a refused password for 7 days
// loses its cached mail but keeps its row, credential and server; a new password resumes it and the sync fetches the
// mail again. Primaries, shorter pauses, active mailboxes and other users' rows are never touched. Against Dovecot.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const DAY = 86_400_000;
const raw = (id: string) => `From: ana@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody\r\n`;

/** A synced mailbox (Dovecot) of a new user, or a further one of `userId`. */
async function synced(prefix: string, ids: string[], userId?: string): Promise<{ account: MailboxAccount; deps: Parameters<typeof syncFolders>[0] }> {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const id of ids) await c.append("INBOX", raw(id));
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, ...(userId ? { userId } : {}) });
  const deps = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} };
  await syncFolders(deps, account.mailboxId);
  await syncEnvelopes(deps, account.mailboxId);
  return { account, deps };
}

const pause = (id: string, agoMs: number) => t.db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: new Date(Date.now() - agoMs) }).where("id", "=", id).execute();
const count = async (table: "messages" | "threads" | "folders", id: string) => (await t.db.selectFrom(table).select("id").where("mailbox_id", "=", id).execute()).length;
const state = (id: string) => t.db.selectFrom("mailboxes").select(["status", "credential_id", "mail_server_id", "cache_purged_at"]).where("id", "=", id).executeTakeFirst();
const userOf = async (id: string) => (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", id).executeTakeFirstOrThrow()).user_id;

describe("purging paused attachments (TASK-023-3)", () => {
  it("a refused password records when the mailbox was paused", async () => {
    const { account } = await synced("pp-pause", []);
    await enqueueMailJob(t.db, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: "writeback.flags", payload: {} });
    const before = Date.now();
    await runNextJob({ db: t.db, directory: new StaticMailboxDirectory([{ ...account, password: "changed-on-the-server" }]), log: () => {} });
    const row = await t.db.selectFrom("mailboxes").select(["status", "paused_at"]).where("id", "=", account.mailboxId).executeTakeFirstOrThrow();
    expect(row.status).toBe("auth_failed");
    expect(row.paused_at!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("after 7 days purges only the cache of paused further mailboxes; the rest keeps everything; a new password resyncs", async () => {
    const primary = await synced("pp-primary", ["p1"]);
    const owner = await userOf(primary.account.mailboxId);
    await t.db.updateTable("mailboxes").set({ is_primary: true }).where("id", "=", primary.account.mailboxId).execute();
    await t.db.updateTable("users").set({ primary_mailbox_id: primary.account.mailboxId }).where("id", "=", owner).execute();
    const old = await synced("pp-old", ["o1", "o2", "o3"], owner);
    const recent = await synced("pp-recent", ["r1"], owner);
    // An earlier primary of the account (TASK-036, ADR-052): not primary, still a sign-in identity, kept like the primary.
    const earlier = await synced("pp-earlier", ["e1"], owner);
    await t.db.updateTable("mailboxes").set({ sign_in: true }).where("id", "=", earlier.account.mailboxId).execute();
    const active = await synced("pp-active", ["a1"]);
    // Another account's further row for the same login as `old`: its own mailbox, not paused.
    const sameLogin = { ...old.account, mailboxId: crypto.randomUUID() };
    await createTestMailbox(t.db, { id: sameLogin.mailboxId, tenantId: sameLogin.tenantId });
    await syncFolders({ ...old.deps, directory: new StaticMailboxDirectory([sameLogin]) }, sameLogin.mailboxId);
    await syncEnvelopes({ ...old.deps, directory: new StaticMailboxDirectory([sameLogin]) }, sameLogin.mailboxId);

    await pause(primary.account.mailboxId, 30 * DAY);
    await pause(earlier.account.mailboxId, 30 * DAY);
    await pause(old.account.mailboxId, PAUSED_PURGE_AFTER_MS + 60_000);
    await pause(recent.account.mailboxId, PAUSED_PURGE_AFTER_MS - 3_600_000);
    const before = await state(old.account.mailboxId);
    const logs: Record<string, unknown>[] = [];

    expect(await purgePausedMailboxes(t.db, (e) => logs.push(e))).toBe(1);
    expect(await count("messages", old.account.mailboxId)).toBe(0);
    expect(await count("threads", old.account.mailboxId)).toBe(0);
    expect(await count("folders", old.account.mailboxId)).toBe(0);
    const after = await state(old.account.mailboxId);
    expect(after).toMatchObject({ status: "auth_failed", credential_id: before!.credential_id, mail_server_id: before!.mail_server_id });
    expect(after!.cache_purged_at).not.toBeNull();
    expect(await t.db.selectFrom("credentials").select("id").where("id", "=", before!.credential_id!).execute()).toHaveLength(1);
    for (const kept of [primary.account.mailboxId, earlier.account.mailboxId, recent.account.mailboxId, active.account.mailboxId, sameLogin.mailboxId]) expect(await count("messages", kept)).toBeGreaterThan(0);
    expect(await count("messages", sameLogin.mailboxId)).toBe(3);
    expect(logs).toEqual([expect.objectContaining({ msg: "paused mailbox cache purged", mailboxId: old.account.mailboxId, messages: 3, threads: 3, folders: expect.any(Number) })]);
    expect(JSON.stringify(logs)).not.toMatch(/dt-mail\.test|Body|o1/);
    // Done once: a later pass does not purge it again.
    expect(await purgePausedMailboxes(t.db, () => {})).toBe(0);

    // What PATCH /mailboxes/:id with the new password does; then the sync fetches everything again.
    await t.db.updateTable("mailboxes").set({ status: "active", paused_at: null, cache_purged_at: null }).where("id", "=", old.account.mailboxId).execute();
    await syncFolders(old.deps, old.account.mailboxId);
    await syncEnvelopes(old.deps, old.account.mailboxId);
    expect(await count("messages", old.account.mailboxId)).toBe(3);
  });

  it("stops when the mailbox was resumed meanwhile (status no longer auth_failed): nothing is deleted", async () => {
    const { account } = await synced("pp-resumed", ["x1"]);
    const owner = await createTestMailbox(t.db);
    await t.db.updateTable("mailboxes").set({ user_id: await userOf(owner) }).where("id", "=", account.mailboxId).execute();
    await pause(account.mailboxId, PAUSED_PURGE_AFTER_MS + 60_000);
    // Resumed between the selection and the first batch.
    await t.db.updateTable("mailboxes").set({ status: "active" }).where("id", "=", account.mailboxId).execute();
    const { purgeMailboxData } = await import("@dt-mail/db");
    expect(await purgeMailboxData(t.db, account.mailboxId, { keepMailbox: true })).toBeNull();
    expect(await count("messages", account.mailboxId)).toBe(1);
    expect((await state(account.mailboxId))!.cache_purged_at).toBeNull();
  });
});
