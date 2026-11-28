import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, mailEnv } from "@dt-mail/test-mail";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { claimNextJob } from "../jobs/queue.js";
import type { ImapFlow } from "imapflow";
import { connectMailbox } from "../imap/connect.js";
import { MailboxNotFoundError, StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { acquireLeases, releaseLeases, renewLeases } from "./lease.js";
import { startSyncRunner, type SyncRunner } from "./sync-runner.js";

// The sync runner against Dovecot (TASK-012-2): ownership, IDLE, takeover. Synthetic mail only.

let t: TestDatabase;
const runners: SyncRunner[] = [];
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop()));
  // Mailboxes of finished tests are not picked up by the next test's runners.
  await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).execute();
  await t.db.deleteFrom("mailbox_leases").execute();
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string) => `From: ana@dt-mail.test\r\nTo: me@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody ${id}\r\n`;

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function mailbox(prefix: string, ids: string[], overrides: Partial<MailboxAccount> = {}) {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const id of ids) await c.append("INBOX", raw(id));
  } finally {
    await c.logout();
  }
  const account = testAccount(user, overrides);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  return { user, account };
}

const has = async (mailboxId: string, id: string) =>
  (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", mailboxId).where("message_id_hdr", "=", `${id}@dt-mail.test`).executeTakeFirst()) !== undefined;

function start(accounts: MailboxAccount[], options: Parameters<typeof startSyncRunner>[1] = {}, logs: Record<string, unknown>[] = []) {
  const r = startSyncRunner({ db: t.db, directory: new StaticMailboxDirectory(accounts), log: (e) => logs.push(e) }, { leaseTickMs: 200, pollMs: 60_000, bodyRequestMs: 200, ...options });
  runners.push(r);
  return r;
}

describe("mailbox leases", () => {
  it("acquire, renew, expire, release; two owners racing never share a mailbox", async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => createTestMailbox(t.db)));
    const [a, b] = await Promise.all([acquireLeases(t.db, "owner-a", { max: 10 }), acquireLeases(t.db, "owner-b", { max: 10 })]);
    expect(new Set([...a, ...b])).toEqual(new Set(ids));
    expect(a.filter((x) => b.includes(x))).toEqual([]);
    expect(await acquireLeases(t.db, "owner-c", { max: 10 })).toEqual([]);
    expect(new Set(await renewLeases(t.db, "owner-a"))).toEqual(new Set(a));
    // Expired: another owner takes it, the old one's renewal no longer returns it.
    await t.db.updateTable("mailbox_leases").set({ expires_at: new Date(Date.now() - 1000) }).where("owner", "=", "owner-b").execute();
    expect(new Set(await acquireLeases(t.db, "owner-c", { max: 10 }))).toEqual(new Set(b));
    expect(await renewLeases(t.db, "owner-b")).toEqual([]);
    // Released (whatever A won in the race, possibly nothing): free for the next owner at once, nothing else is.
    await releaseLeases(t.db, "owner-a");
    expect(new Set(await acquireLeases(t.db, "owner-d", { max: 10 }))).toEqual(new Set(a));
    expect(await acquireLeases(t.db, "owner-d", { max: 0 })).toEqual([]);
  });

  it("mail jobs are claimed only for owned mailboxes", async () => {
    const mine = await createTestMailbox(t.db);
    const other = await createTestMailbox(t.db);
    await t.db.transaction().execute(async (trx) => {
      await enqueueMailJob(trx, { tenantId: DEFAULT_TENANT_ID, mailboxId: other, kind: "draft.append", payload: { draftId: randomUUID(), version: 1 }, dedupeKey: `d:${randomUUID()}` });
    });
    expect(await claimNextJob(t.db, ["draft.append"], [mine])).toBeNull();
    expect(await claimNextJob(t.db, ["draft.append"], [])).toBeNull();
    expect((await claimNextJob(t.db, ["draft.append"], [other]))?.mailboxId).toBe(other);
  });
});

describe("sync runner against Dovecot", () => {
  it("syncs a new mailbox, then a change made by a second IMAP client appears within seconds (IDLE)", async () => {
    const { user, account } = await mailbox("r012a", ["r1", "r2"]);
    const logs: Record<string, unknown>[] = [];
    const runner = start([account], {}, logs);
    await until("initial sync", () => has(account.mailboxId, "r2"));
    expect(runner.owned()).toEqual([account.mailboxId]);
    // Give IDLE a moment to be in place, then change the mailbox from another client.
    await new Promise((r) => setTimeout(r, 500));
    const c = await connectImap(user);
    const started = Date.now();
    try {
      await c.append("INBOX", raw("r3"));
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageFlagsAdd({ header: { "message-id": "<r1@dt-mail.test>" } }, ["\\Flagged"]);
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    await until("new mail", () => has(account.mailboxId, "r3"), 10_000);
    const flagged = await until("flag", async () => (await t.db.selectFrom("messages").select("flagged").where("mailbox_id", "=", account.mailboxId).where("message_id_hdr", "=", "r1@dt-mail.test").executeTakeFirstOrThrow()).flagged, 10_000);
    const ms = Date.now() - started;
    expect(flagged).toBe(true);
    // The poll interval is 60 s here: only IDLE can make this fast.
    expect(ms).toBeLessThan(5_000);
    logs.push({ msg: "test: change visible", ms });
    expect(JSON.stringify(logs)).not.toMatch(/dt-mail\.test|Body|r3/);
  });

  it("a worker that dies keeps nothing: another one takes over after the lease and syncs new mail", async () => {
    const { user, account } = await mailbox("r012b", ["t1"]);
    const a = start([account], { owner: "worker-a", leaseTtlMs: 1_500, idle: false });
    await until("initial sync", () => has(account.mailboxId, "t1"));
    await a.stop({ release: false });
    const b = start([account], { owner: "worker-b", leaseTtlMs: 1_500, idle: false, pollMs: 300 });
    // While A's lease is alive B gets nothing.
    await new Promise((r) => setTimeout(r, 300));
    expect(b.owned()).toEqual([]);
    const c = await connectImap(user);
    try {
      await c.append("INBOX", raw("t2"));
    } finally {
      await c.logout();
    }
    await until("takeover", async () => b.owned().includes(account.mailboxId), 10_000);
    await until("new mail after takeover", () => has(account.mailboxId, "t2"), 10_000);
    const lease = await t.db.selectFrom("mailbox_leases").select("owner").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow();
    expect(lease.owner).toBe("worker-b");
  });

  it("two workers split the mailboxes: each is owned and synced by exactly one", async () => {
    const boxes = await Promise.all(["s1", "s2", "s3", "s4"].map((id, i) => mailbox(`r012c${i}`, [id])));
    const accounts = boxes.map((b) => b.account);
    const a = start(accounts, { owner: "split-a", maxMailboxes: 2, idle: false });
    const b = start(accounts, { owner: "split-b", maxMailboxes: 2, idle: false });
    await until("all synced", async () => (await Promise.all(boxes.map((x, i) => has(x.account.mailboxId, `s${i + 1}`)))).every(Boolean));
    expect(a.owned()).toHaveLength(2);
    expect(b.owned()).toHaveLength(2);
    expect(new Set([...a.owned(), ...b.owned()])).toEqual(new Set(accounts.map((x) => x.mailboxId)));
    const dup = await sql<{ n: string }>`select count(*) - count(distinct (mailbox_id, identity_key)) as n from messages`.execute(t.db);
    expect(dup.rows[0]!.n).toBe("0");
  });

  it("a body requested by a client (older than the eager window) is fetched within seconds", async () => {
    const user = freshUser("r012d");
    const c = await connectImap(user);
    try {
      await c.append("INBOX", raw("old"), [], new Date(Date.now() - 400 * 86_400_000));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    start([account], { idle: false });
    await until("initial sync", () => has(account.mailboxId, "old"));
    const state = () => t.db.selectFrom("messages").select(["id", "body_state"]).where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow();
    // Outside the 90-day window: still pending after the cycle.
    await new Promise((r) => setTimeout(r, 500));
    expect((await state()).body_state).toBe("pending");
    await t.db.updateTable("messages").set({ body_requested_at: new Date() }).where("id", "=", (await state()).id).execute();
    await until("requested body", async () => (await state()).body_state === "fetched", 10_000);
  });

  it("a refused password pauses the mailbox (auth_failed) and gives the lease back, without retrying", async () => {
    const user = freshUser("r012e");
    const account = testAccount(user, { password: `${mailEnv.password}-wrong` });
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const logs: Record<string, unknown>[] = [];
    // IDLE on (as in prod): the IDLE connection is the first login.
    const r = start([account], {}, logs);
    await until("auth_failed", async () => (await t.db.selectFrom("mailboxes").select("status").where("id", "=", account.mailboxId).executeTakeFirstOrThrow()).status === "auth_failed");
    await until("lease released", async () => (await t.db.selectFrom("mailbox_leases").select("owner").where("mailbox_id", "=", account.mailboxId).executeTakeFirst()) === undefined);
    expect(r.owned()).toEqual([]);
    await new Promise((res) => setTimeout(res, 600));
    expect(logs.filter((l) => l.msg === "mailbox sync stopped")).toHaveLength(1);
  });

  it("withMailbox runs one task per mailbox at a time (sync and mail jobs share it)", async () => {
    const r = start([], { idle: false });
    const order: string[] = [];
    const task = (name: string, ms: number) => async () => {
      order.push(`${name}+`);
      await new Promise((res) => setTimeout(res, ms));
      order.push(`${name}-`);
    };
    await Promise.all([r.withMailbox("m", task("a", 50)), r.withMailbox("m", task("b", 10)), r.withMailbox("other", task("c", 5))]);
    expect(order.indexOf("a-")).toBeLessThan(order.indexOf("b+"));
    expect(order.indexOf("c+")).toBeLessThan(order.indexOf("a-"));
    // A failing task does not block the next one.
    await expect(r.withMailbox("m", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await r.withMailbox("m", async () => 42)).toBe(42);
  });

  it("a server that ends the IDLE connection right away is retried with backoff, not in a login loop", async () => {
    const { account } = await mailbox("r012f", ["f1"]);
    let logins = 0;
    const connect = async (a: MailboxAccount) => {
      logins++;
      const c = await connectMailbox(a);
      // Ends every session as soon as it idles (a server or proxy dropping IDLE).
      const idle = c.idle.bind(c);
      c.idle = (async () => {
        setTimeout(() => void c.close(), 20);
        return idle();
      }) as typeof c.idle;
      return c;
    };
    start([account], { connect, bodyRequestMs: 100 });
    await until("initial sync", () => has(account.mailboxId, "f1"));
    const before = logins;
    await new Promise((r) => setTimeout(r, 6_000));
    // Backoff 2 s, 4 s, …: at most a few IDLE attempts (and their catch-up cycles) in 6 s, not one every 100 ms.
    expect(logins - before).toBeLessThanOrEqual(8);
  });

  it("no IDLE connection is left open when a mailbox stops (dropped, or stop during connect)", async () => {
    const { account } = await mailbox("r012g", ["g1"]);
    const clients: ImapFlow[] = [];
    let available = true;
    const directory = {
      get: async (id: string) => {
        if (!available) throw new MailboxNotFoundError(id);
        return account;
      },
    };
    const connect = async (a: MailboxAccount) => {
      const c = await connectMailbox(a);
      clients.push(c);
      return c;
    };
    const r = startSyncRunner({ db: t.db, directory, log: () => {} }, { leaseTickMs: 200, pollMs: 300, bodyRequestMs: 200, connect });
    runners.push(r);
    await until("initial sync", () => has(account.mailboxId, "g1"));
    await until("idle open", async () => clients.some((c) => c.usable && c.idling));
    available = false;
    await until("dropped", async () => r.owned().length === 0);
    await until("all connections closed", async () => clients.every((c) => !c.usable), 5_000);
  });

  it("busy(): true while a task of the mailbox runs (the job runner claims other mailboxes' jobs then)", async () => {
    const r = start([], { idle: false });
    let release!: () => void;
    const held = r.withMailbox("m1", () => new Promise<void>((res) => (release = res)));
    expect(r.busy("m1")).toBe(true);
    expect(r.busy("m2")).toBe(false);
    await until("task started", async () => typeof release === "function");
    release();
    await held;
    await new Promise((res) => setTimeout(res, 0));
    expect(r.busy("m1")).toBe(false);
  });
});

describe("pickup of a new mailbox (TASK-007b)", () => {
  it("a mailbox added while the runner runs is owned and synced within the default 5 s lease tick", async () => {
    const user = freshUser("added");
    const account = testAccount(user);
    // The default tick: no leaseTickMs.
    const r = startSyncRunner({ db: t.db, directory: new StaticMailboxDirectory([account]), log: () => undefined }, { pollMs: 60_000, bodyRequestMs: 200 });
    runners.push(r);
    await new Promise((res) => setTimeout(res, 300)); // the first tick (at start) has passed
    const added = Date.now();
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await until("lease", async () => r.owned().includes(account.mailboxId), 6_000);
    const tookMs = Date.now() - added;
    await until("inbox synced", async () => (await t.db.selectFrom("folders").select("initial_synced_at").where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirst())?.initial_synced_at, 15_000);
    expect(tookMs).toBeLessThanOrEqual(5_500);
  });
});

describe("one IMAP account in two DT Mail accounts (ADR-037)", () => {
  it("two mailbox rows on the same server login are owned and synced separately, each with its own messages", async () => {
    const user = freshUser("shared");
    const c = await connectImap(user);
    try {
      await c.append("INBOX", raw("shared-1"));
    } finally {
      await c.logout();
    }
    const a = testAccount(user, { mailboxId: randomUUID() });
    const b = testAccount(user, { mailboxId: randomUUID() });
    for (const acc of [a, b]) await createTestMailbox(t.db, { id: acc.mailboxId, tenantId: acc.tenantId });
    const r = start([a, b]);
    await until("both synced", async () => (await has(a.mailboxId, "shared-1")) && (await has(b.mailboxId, "shared-1")));
    expect(new Set(r.owned())).toEqual(new Set([a.mailboxId, b.mailboxId]));
    const rows = await t.db.selectFrom("messages").select(["id", "mailbox_id"]).where("message_id_hdr", "=", "shared-1@dt-mail.test").execute();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((x) => x.mailbox_id))).toEqual(new Set([a.mailboxId, b.mailboxId]));
  });
});
