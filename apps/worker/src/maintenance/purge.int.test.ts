import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, imapConnections } from "@dt-mail/test-mail";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { enqueueMailJob } from "@dt-mail/db";
import { runNextJob } from "../jobs/runner.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { startSyncRunner, type SyncRunner } from "../runner/sync-runner.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { purgeRemovedMailboxes, startMaintenance } from "./purge.js";

// A removed mailbox (TASK-023-2, ADR-046) against Dovecot: the worker that syncs it with IDLE stops on its next lease
// tick (no lease, no IMAP connection left), and the maintenance loop deletes its rows; another mailbox of the same
// runner keeps syncing. Synthetic mail only.

let t: TestDatabase;
const runners: SyncRunner[] = [];
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop()));
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string) => `From: ana@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody\r\n`;

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false> | T, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function mailbox(prefix: string, ids: string[]): Promise<{ user: string; account: MailboxAccount }> {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const id of ids) await c.append("INBOX", raw(id));
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  return { user, account };
}

const messages = async (mailboxId: string) => (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", mailboxId).execute()).length;

/** What DELETE /mailboxes/:id does in its transaction (the api test covers the endpoint itself). */
async function removeLikeTheApi(mailboxId: string) {
  await t.db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom("mailboxes").select("credential_id").where("id", "=", mailboxId).forUpdate().executeTakeFirstOrThrow();
    await trx.updateTable("mailboxes").set({ status: "removing", credential_id: null }).where("id", "=", mailboxId).execute();
    await trx.deleteFrom("credentials").where("id", "=", row.credential_id!).execute();
    await trx.deleteFrom("mailbox_leases").where("mailbox_id", "=", mailboxId).execute();
  });
}

describe("removing a mailbox in a running worker (TASK-023-2)", () => {
  it("stops syncing at once: no lease, no IDLE connection; the maintenance loop deletes its rows; the other mailbox keeps going", async () => {
    const gone = await mailbox("rm-gone", ["g1", "g2"]);
    const kept = await mailbox("rm-kept", ["k1"]);
    const logs: Record<string, unknown>[] = [];
    const runner = startSyncRunner(
      { db: t.db, directory: new StaticMailboxDirectory([gone.account, kept.account]), log: (e) => logs.push(e) },
      { leaseTickMs: 5_000, pollMs: 60_000, bodyRequestMs: 200, idle: true },
    );
    runners.push(runner);
    await until("initial sync", async () => (await messages(gone.account.mailboxId)) === 2 && (await messages(kept.account.mailboxId)) === 1);
    await until("IDLE open", () => imapConnections(gone.user) > 0);

    const removedAt = Date.now();
    await removeLikeTheApi(gone.account.mailboxId);
    // The production lease tick (5 s): the loop stops and closes its connections.
    await until("loop stopped", () => !runner.owned().includes(gone.account.mailboxId), 8_000);
    await until("IMAP connections closed", () => imapConnections(gone.user) === 0, 8_000);
    const stoppedMs = Date.now() - removedAt;
    expect(stoppedMs).toBeLessThan(7_000);
    expect(await t.db.selectFrom("mailbox_leases").select("mailbox_id").where("mailbox_id", "=", gone.account.mailboxId).execute()).toEqual([]);
    expect(runner.owned()).toEqual([kept.account.mailboxId]);

    // Not taken again by any later tick (status `removing` is never acquired).
    await new Promise((r) => setTimeout(r, 5_500));
    expect(runner.owned()).toEqual([kept.account.mailboxId]);
    expect(imapConnections(gone.user)).toBe(0);

    const maintenance = startMaintenance({ db: t.db, log: (e) => logs.push(e) }, { removedEveryMs: 200 });
    try {
      await until("purged", async () => !(await t.db.selectFrom("mailboxes").select("id").where("id", "=", gone.account.mailboxId).executeTakeFirst()));
    } finally {
      await maintenance.stop();
    }
    expect(await messages(gone.account.mailboxId)).toBe(0);
    expect(await messages(kept.account.mailboxId)).toBe(1);
    expect(logs).toContainEqual(expect.objectContaining({ msg: "mailbox removed", mailboxId: gone.account.mailboxId, messages: 2, threads: 2 }));
    // Ids and counts only in the log.
    expect(JSON.stringify(logs)).not.toMatch(/dt-mail\.test|Body|g1/);

    // The kept mailbox still syncs: new mail arrives through its IDLE connection.
    const c = await connectImap(kept.user);
    try {
      await c.append("INBOX", raw("k2"));
    } finally {
      await c.logout();
    }
    await until("kept mailbox syncs", async () => (await messages(kept.account.mailboxId)) === 2, 10_000);
  }, 60_000);

  it("a refused password seen after the removal does not turn `removing` back into a paused (visible) mailbox", async () => {
    const { account } = await mailbox("rm-refused", []);
    await enqueueMailJob(t.db, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: "writeback.flags", payload: {} });
    await removeLikeTheApi(account.mailboxId);
    // A job that started before the removal logs in with the old password, which the server now refuses.
    const wrong = { ...account, password: "not-the-password" };
    expect(await runNextJob({ db: t.db, directory: new StaticMailboxDirectory([wrong]), log: () => {} })).toBe(true);
    expect(await t.db.selectFrom("mailboxes").select("status").where("id", "=", account.mailboxId).executeTakeFirstOrThrow()).toEqual({ status: "removing" });
    expect(await purgeRemovedMailboxes(t.db, () => {})).toBe(1);
  });

  it("purgeRemovedMailboxes leaves active and paused mailboxes alone and is a no-op without removed ones", async () => {
    const active = await createTestMailbox(t.db);
    const paused = await createTestMailbox(t.db);
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", paused).execute();
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("status", "=", "active").where("id", "<>", active).execute();
    expect(await purgeRemovedMailboxes(t.db, () => {})).toBe(0);
    expect(await t.db.selectFrom("mailboxes").select("id").where("id", "in", [active, paused]).execute()).toHaveLength(2);
  });
});
