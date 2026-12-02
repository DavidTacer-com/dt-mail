import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, lockThreads, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-045: read/unread on a whole view (`POST /threads/actions/all`) and the view count (`GET /threads/count`): the
// cutoff, other users and tenants, repeats, validation and a large mailbox. The view × scope matrix is in
// action-matrix.int.test.ts. Synthetic rows only (no mail content).

let t: IntApp;
let uid = 1;
const base = Date.UTC(2026, 10, 1);

interface Box {
  id: string;
  p: Principal;
  inbox: string;
  archive: string;
}

async function box(address: string, opts: { userId?: string; tenantId?: string } = {}): Promise<Box> {
  const tenantId = opts.tenantId ?? DEFAULT_TENANT_ID;
  const id = await createTestMailbox(t.t.db, { address, tenantId, ...(opts.userId ? { userId: opts.userId } : {}) });
  const userId = (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", id).executeTakeFirstOrThrow()).user_id;
  const folder = async (path: string, role: "inbox" | "archive") =>
    (await t.t.db.insertInto("folders").values({ tenant_id: tenantId, mailbox_id: id, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow()).id;
  return { id, p: { tenantId, userId }, inbox: await folder("INBOX", "inbox"), archive: await folder("Archive", "archive") };
}

/** `n` one-message unread threads in a folder, in three statements. */
async function many(b: Box, folderId: string, n: number, seen = false): Promise<void> {
  const first = uid;
  uid += n;
  await sql`
    with th as (
      insert into threads (tenant_id, mailbox_id, first_message_at, last_message_at, message_count, unread_count)
      select ${b.p.tenantId}::uuid, ${b.id}::uuid, ts, ts, 1, ${seen ? 0 : 1}
      from (select ${new Date(base).toISOString()}::timestamptz + make_interval(mins => g) as ts from generate_series(1, ${n}::int) g) x
      returning id, last_message_at
    ), msg as (
      insert into messages (tenant_id, mailbox_id, identity_key, received_at, size, seen, thread_id, from_addrs)
      select ${b.p.tenantId}::uuid, ${b.id}::uuid, 'm:' || gen_random_uuid(), last_message_at, 1, ${seen}, id, '[]'::jsonb from th
      returning id
    )
    insert into message_locations (folder_id, uid, tenant_id, message_id, seen)
    select ${folderId}::uuid, ${first}::bigint + row_number() over (), ${b.p.tenantId}::uuid, id, ${seen} from msg`.execute(t.t.db);
}

/** One thread with `count` unread messages in a folder; their ids. */
async function thread(b: Box, folderId: string, count = 1, threadId?: string): Promise<{ thread: string; messages: string[] }> {
  const th =
    threadId ??
    (await t.t.db.insertInto("threads").values({ tenant_id: b.p.tenantId, mailbox_id: b.id, last_message_at: new Date(base), first_message_at: new Date(base), message_count: count, unread_count: count }).returning("id").executeTakeFirstOrThrow()).id;
  const messages: string[] = [];
  for (let i = 0; i < count; i++) {
    const m = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: b.p.tenantId, mailbox_id: b.id, identity_key: `m:${randomUUID()}`, received_at: new Date(base + uid * 1000), size: 1, seen: false, thread_id: th, from_addrs: JSON.stringify([]) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: folderId, uid: uid++, tenant_id: b.p.tenantId, message_id: m.id, seen: false }).execute();
    messages.push(m.id);
  }
  if (threadId) await sql`update threads set message_count = message_count + ${count}, unread_count = unread_count + ${count}, last_message_at = now() where id = ${threadId}`.execute(t.t.db);
  return { thread: th, messages };
}

async function call<T = Record<string, unknown>>(p: Principal, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as T };
}

const unreadIn = async (mailboxId: string) =>
  Number((await sql<{ n: string }>`select count(*) as n from message_locations l join folders f on f.id = l.folder_id where f.mailbox_id = ${mailboxId} and not l.seen`.execute(t.t.db)).rows[0]!.n);
const seenOf = async (messageIds: string[]) => (await t.t.db.selectFrom("message_locations").select("seen").where("message_id", "in", messageIds).execute()).map((r) => r.seen);

beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t?.close();
});

describe("GET /threads/count (TASK-045)", () => {
  it("counts the view's threads over every page, those with unread mail, and says as of when", async () => {
    const b = await box(`count-${randomUUID().slice(0, 8)}@count.test`);
    await many(b, b.inbox, 7);
    await many(b, b.inbox, 5, true);
    await many(b, b.archive, 3);
    const r = await call<{ threads: number; unreadThreads: number; asOf: string }>(b.p, "GET", "/threads/count?view=inbox");
    expect(r.status).toBe(200);
    expect(r.body.threads).toBe(12);
    expect(r.body.unreadThreads).toBe(7);
    expect(Math.abs(Date.parse(r.body.asOf) - Date.now())).toBeLessThan(60_000);
    expect((await call<{ threads: number }>(b.p, "GET", `/threads/count?view=inbox&unread=true&mailboxId=${b.id}`)).body.threads).toBe(7);
    expect((await call<{ threads: number }>(b.p, "GET", `/threads/count?view=folder&folderId=${b.archive}`)).body.threads).toBe(3);
    // The list's own validation.
    expect((await call(b.p, "GET", `/threads/count?view=inbox&folderId=${b.archive}`)).status).toBe(400);
  });
});

describe("POST /threads/actions/all (TASK-045)", () => {
  it("leaves mail that arrived after the cutoff unread, in old threads and new ones", async () => {
    const b = await box(`cut-${randomUUID().slice(0, 8)}@cut.test`);
    const old = await thread(b, b.inbox, 2);
    const { asOf } = (await call<{ asOf: string }>(b.p, "GET", "/threads/count?view=inbox")).body;
    // Mail the sync stores after the user opened the confirm (the count): a reply in the old thread and a new thread.
    await sql`select pg_sleep(0.01)`.execute(t.t.db);
    const reply = await thread(b, b.inbox, 1, old.thread);
    const fresh = await thread(b, b.inbox, 1);
    const r = await call<{ threads: number; changed: number }>(b.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox", before: asOf });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ threads: 1, changed: 2 });
    expect(await seenOf(old.messages)).toEqual([true, true]);
    expect(await seenOf(reply.messages)).toEqual([false]);
    expect(await seenOf(fresh.messages)).toEqual([false]);
    // Both threads still list as unread, with one unread message each.
    const list = await call<{ items: { id: string; unreadCount: number }[] }>(b.p, "GET", "/threads?view=inbox&unread=true");
    expect(Object.fromEntries(list.body.items.map((i) => [i.id, i.unreadCount]))).toEqual({ [old.thread]: 1, [fresh.thread]: 1 });
    // A cutoff in the future is now.
    const later = await call<{ changed: number }>(b.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox", before: "2999-01-01T00:00:00Z" });
    expect(later.body.changed).toBe(2);
    expect(await unreadIn(b.id)).toBe(0);
  });

  it("is a write-back like any read: pending rows, one flags job per mailbox, change records; again changes nothing; no undo", async () => {
    const b = await box(`wb-${randomUUID().slice(0, 8)}@wb.test`);
    await many(b, b.inbox, 30);
    const { asOf } = (await call<{ asOf: string }>(b.p, "GET", "/threads/count?view=inbox")).body;
    const seqBefore = (await sql<{ s: string | null }>`select max(seq)::text as s from changes where user_id = ${b.p.userId}`.execute(t.t.db)).rows[0]!.s ?? "0";
    const r = await call<Record<string, unknown>>(b.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox", before: asOf });
    expect(r.body).toEqual({ threads: 30, changed: 30 });
    expect(r.body).not.toHaveProperty("undo");
    const pending = await t.t.db.selectFrom("pending_flag_ops").select(["flag", "value"]).where("mailbox_id", "=", b.id).execute();
    expect(pending).toHaveLength(30);
    expect(pending.every((x) => x.flag === "\\Seen" && x.value)).toBe(true);
    const jobs = await t.t.db.selectFrom("mail_jobs").select(["kind", "state"]).where("mailbox_id", "=", b.id).execute();
    expect(jobs).toEqual([{ kind: "writeback.flags", state: "queued" }]);
    const changes = await sql<{ entity: string; n: string }>`select entity, count(*)::text as n from changes where user_id = ${b.p.userId} and seq > ${seqBefore}::bigint group by entity order by entity`.execute(t.t.db);
    expect(changes.rows).toEqual([{ entity: "message", n: "30" }, { entity: "thread", n: "30" }]);
    const again = await call(b.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox" });
    expect(again.body).toEqual({ threads: 0, changed: 0 });
    // Unread again (the latest message of each thread), then read: the pending rows follow the wanted value.
    expect((await call(b.p, "POST", "/threads/actions/all", { action: "markUnread", view: "inbox" })).body).toEqual({ threads: 30, changed: 30 });
    expect(await unreadIn(b.id)).toBe(30);
  });

  it("touches only the caller's own mailboxes: other users, other tenants, foreign scopes are 404 and change nothing", async () => {
    const run = randomUUID().slice(0, 8);
    const alice = await box(`alice-${run}@shared.test`);
    const bob = await box(`bob-${run}@shared.test`);
    await many(alice, alice.inbox, 20);
    await many(bob, bob.inbox, 4);
    // Another tenant with a user whose id is alice's tenant-less twin: the tenant decides too.
    const tenant = await t.t.db.insertInto("tenants").values({ name: "Other", slug: `other-${run}` }).returning("id").executeTakeFirstOrThrow();
    const eve = await box(`eve-${run}@shared.test`, { tenantId: tenant.id });
    await many(eve, eve.inbox, 3);

    // Bob, All inboxes: only his own.
    expect((await call(bob.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox" })).body).toEqual({ threads: 4, changed: 4 });
    // Bob's domain group: the domain is shared, the mailboxes are not.
    expect((await call(bob.p, "POST", "/threads/actions/all", { action: "markUnread", view: "inbox", domain: "shared.test" })).body).toEqual({ threads: 4, changed: 4 });
    expect(await unreadIn(alice.id)).toBe(20);
    // Foreign mailbox and folder: 404, nothing changes.
    for (const body of [
      { action: "markRead", view: "inbox", mailboxId: alice.id },
      { action: "markRead", view: "folder", folderId: alice.inbox },
      { action: "markRead", view: "inbox", domain: "nowhere.test" },
    ]) {
      const r = await call<{ error: { code: string } }>(bob.p, "POST", "/threads/actions/all", body);
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe("not_found");
    }
    // Alice's user id under another tenant sees nothing of hers.
    expect((await call(eve.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox", mailboxId: alice.id })).status).toBe(404);
    expect((await call({ tenantId: tenant.id, userId: alice.p.userId }, "POST", "/threads/actions/all", { action: "markRead", view: "inbox" })).body).toEqual({ threads: 0, changed: 0 });
    expect((await call(bob.p, "GET", `/threads/count?view=inbox&mailboxId=${alice.id}`)).status).toBe(404);
    expect(await unreadIn(alice.id)).toBe(20);
    expect(await unreadIn(eve.id)).toBe(3);
    expect(await t.t.db.selectFrom("pending_flag_ops").select("folder_id").where("mailbox_id", "in", [alice.id, eve.id]).execute()).toEqual([]);
  });

  it("refuses other actions, a bad cutoff, and mailboxId with domain", async () => {
    const b = await box(`val-${randomUUID().slice(0, 8)}@val.test`);
    for (const body of [
      { action: "trash", view: "inbox" },
      { action: "markRead" },
      { action: "markRead", view: "inbox", before: "yesterday" },
      { action: "markRead", view: "inbox", mailboxId: b.id, domain: "val.test" },
      { action: "markRead", view: "folder" },
    ])
      expect((await call(b.p, "POST", "/threads/actions/all", body)).status).toBe(400);
  });

  it(`marks ${Number(process.env.TASK045_THREADS ?? 5000)} threads read in short transactions`, { timeout: 120_000 }, async () => {
    const n = Number(process.env.TASK045_THREADS ?? 5000);
    const b = await box(`big-${randomUUID().slice(0, 8)}@big.test`);
    await many(b, b.inbox, n);
    await many(b, b.archive, 200);
    // A real mailbox's tables have statistics (autovacuum analyses after a sync's inserts); 10 000 rows inserted in one
    // statement a moment ago look like a handful to the planner, which then picks nested loops no real mailbox gets.
    await sql`analyze threads, messages, message_locations`.execute(t.t.db);
    expect((await call<{ unreadThreads: number }>(b.p, "GET", "/threads/count?view=inbox")).body.unreadThreads).toBe(n);
    // While it runs, another writer of the mailbox (the sync) waits for the thread lock only as long as one batch takes.
    let running = true;
    const waits: number[] = [];
    const probe = (async () => {
      while (running) {
        const started = performance.now();
        await t.t.db.transaction().execute(async (trx) => {
          await lockThreads(trx, b.id);
        });
        waits.push(performance.now() - started);
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    const started = performance.now();
    const r = await call<{ threads: number; changed: number }>(b.p, "POST", "/threads/actions/all", { action: "markRead", view: "inbox" });
    const ms = performance.now() - started;
    running = false;
    await probe;
    expect(r.body).toEqual({ threads: n, changed: n });
    expect(await unreadIn(b.id)).toBe(200); // the Archive's
    expect(Number((await sql<{ n: string }>`select count(*) as n from pending_flag_ops where mailbox_id = ${b.id}`.execute(t.t.db)).rows[0]!.n)).toBe(n);
    process.stdout.write(`${JSON.stringify({ test: "TASK-045 large", threads: n, ms: Math.round(ms), probes: waits.length, maxLockWaitMs: Math.round(Math.max(...waits)) })}\n`);
    expect(waits.length).toBeGreaterThan(1);
    expect(Math.max(...waits)).toBeLessThan(2_000);
  });
});
