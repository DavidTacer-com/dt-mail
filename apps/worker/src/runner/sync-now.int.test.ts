import { migrateToLatest, requestSyncNow } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { connectMailbox } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { listenSyncNow } from "./sync-now.js";
import { startSyncRunner, type SyncRunner } from "./sync-runner.js";

// TASK-071 (ADR-086): "Preveri novo pošto" wakes the owned mailbox's loop over `dt_sync_now`; wakes coalesce and the
// loop opens no connection beyond its own. Synthetic mail only; IDLE off and a 60 s poll, so only the request can make
// new mail appear within seconds.

let t: TestDatabase;
const stops: (() => Promise<void>)[] = [];
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
  await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).execute();
  await t.db.deleteFrom("mailbox_leases").execute();
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string) => `From: ana@dt-mail.test\r\nTo: me@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody ${id}\r\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function append(user: string, id: string) {
  const c = await connectImap(user);
  try {
    await c.append("INBOX", raw(id));
  } finally {
    await c.logout();
  }
}

async function mailbox(prefix: string, ids: string[]) {
  const user = freshUser(prefix);
  for (const id of ids) await append(user, id);
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  return { user, account };
}

const has = async (mailboxId: string, id: string) =>
  (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", mailboxId).where("message_id_hdr", "=", `${id}@dt-mail.test`).executeTakeFirst()) !== undefined;

/** Counts the loop's IMAP logins and the most connections open at once. */
function countingConnect() {
  const stats = { logins: 0, open: 0, maxOpen: 0 };
  const connect = async (account: MailboxAccount): Promise<ImapFlow> => {
    const c = await connectMailbox(account);
    stats.logins++;
    stats.open++;
    stats.maxOpen = Math.max(stats.maxOpen, stats.open);
    c.once("close", () => stats.open--);
    return c;
  };
  return { stats, connect };
}

function start(accounts: MailboxAccount[], connect: (a: MailboxAccount) => Promise<ImapFlow>, logs: Record<string, unknown>[]) {
  const runner: SyncRunner = startSyncRunner({ db: t.db, directory: new StaticMailboxDirectory(accounts), log: (e) => logs.push(e) }, { leaseTickMs: 200, pollMs: 60_000, bodyRequestMs: 60_000, idle: false, connect });
  stops.push(() => runner.stop());
  return runner;
}

async function listening(runner: SyncRunner, logs: Record<string, unknown>[]) {
  let ready!: () => void;
  const up = new Promise<void>((r) => (ready = r));
  const l = listenSyncNow({ runner, log: (e) => logs.push(e), env: t.env, onState: (s) => s === "up" && ready() });
  stops.push(() => l.close());
  await up;
}

/** Waits until the loop has opened no connection for `quietMs` (its cycle is over). */
async function settled(stats: { logins: number; open: number }, quietMs = 1_000) {
  let last = -1;
  for (;;) {
    if (stats.logins === last && stats.open === 0) return;
    last = stats.logins;
    await sleep(quietMs);
  }
}

describe("sync now", () => {
  it("a request over dt_sync_now brings new mail in at once, without waiting for the poll", async () => {
    const { user, account } = await mailbox("t071a", ["n1"]);
    const { stats, connect } = countingConnect();
    const logs: Record<string, unknown>[] = [];
    const runner = start([account], connect, logs);
    await listening(runner, logs);
    await until("initial sync", () => has(account.mailboxId, "n1"));
    await settled(stats);
    await append(user, "n2");
    await sleep(500);
    expect(await has(account.mailboxId, "n2")).toBe(false); // the 60 s poll is far away
    const started = Date.now();
    await requestSyncNow(t.db, [account.mailboxId]);
    await until("new mail", () => has(account.mailboxId, "n2"), 5_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(logs).toContainEqual({ msg: "sync now requested", mailboxes: 1 });
    expect(stats.maxOpen).toBe(1);
    expect(JSON.stringify(logs)).not.toMatch(/dt-mail\.test|Body|n2/);
  });

  it("many requests during a running cycle coalesce into one more cycle, never a connection more at a time", async () => {
    const { account } = await mailbox("t071b", ["c1"]);
    const { stats, connect } = countingConnect();
    const logs: Record<string, unknown>[] = [];
    const runner = start([account], connect, logs);
    await until("initial sync", () => has(account.mailboxId, "c1"));
    await settled(stats);
    // One request alone: the logins of one cycle.
    let before = stats.logins;
    expect(runner.syncNow([account.mailboxId])).toEqual([account.mailboxId]);
    await settled(stats);
    const perCycle = stats.logins - before;
    expect(perCycle).toBeGreaterThan(0);
    // Ten requests, the first starts a cycle, the other nine arrive while it runs.
    before = stats.logins;
    runner.syncNow([account.mailboxId]);
    await until("cycle running", async () => stats.logins > before, 5_000);
    for (let i = 0; i < 9; i++) runner.syncNow([account.mailboxId, account.mailboxId]);
    await settled(stats);
    expect(stats.logins - before).toBeLessThanOrEqual(2 * perCycle);
    expect(stats.maxOpen).toBe(1);
  });

  it("wakes only mailboxes this process owns; an unknown id is ignored", async () => {
    const { account } = await mailbox("t071c", ["o1"]);
    const other = await createTestMailbox(t.db);
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", other).execute();
    const { stats, connect } = countingConnect();
    const logs: Record<string, unknown>[] = [];
    const runner = start([account], connect, logs);
    await until("initial sync", () => has(account.mailboxId, "o1"));
    await settled(stats);
    expect(runner.syncNow([other])).toEqual([]);
    expect(runner.syncNow([other, account.mailboxId])).toEqual([account.mailboxId]);
    await runner.stop();
    expect(runner.syncNow([account.mailboxId])).toEqual([]);
  });
});
