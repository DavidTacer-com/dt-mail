import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-059 (ADR-078): snooze and unsnooze through `POST /threads/actions`, the Inbox without snoozed threads, the Snoozed
// view, counts, undo, trash ending a snooze, validation and other users. Synthetic rows only (no mail content).

let t: IntApp;
let uid = 1;
const base = Date.UTC(2026, 10, 1);

interface Box {
  id: string;
  p: Principal;
  inbox: string;
  trash: string;
}

async function box(address: string): Promise<Box> {
  const id = await createTestMailbox(t.t.db, { address, tenantId: DEFAULT_TENANT_ID });
  const userId = (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", id).executeTakeFirstOrThrow()).user_id;
  const folder = async (path: string, role: "inbox" | "trash") =>
    (await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: id, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow()).id;
  return { id, p: { tenantId: DEFAULT_TENANT_ID, userId }, inbox: await folder("INBOX", "inbox"), trash: await folder("Trash", "trash") };
}

/** A one-message unread Inbox thread, `minutes` after the base time. */
async function thread(b: Box, minutes: number): Promise<string> {
  const at = new Date(base + minutes * 60_000);
  const th = (await t.t.db.insertInto("threads").values({ tenant_id: b.p.tenantId, mailbox_id: b.id, last_message_at: at, first_message_at: at, message_count: 1, unread_count: 1 }).returning("id").executeTakeFirstOrThrow()).id;
  const m = await t.t.db
    .insertInto("messages")
    .values({ tenant_id: b.p.tenantId, mailbox_id: b.id, identity_key: `m:${randomUUID()}`, received_at: at, size: 1, seen: false, thread_id: th, from_addrs: JSON.stringify([]) })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ folder_id: b.inbox, uid: uid++, tenant_id: b.p.tenantId, message_id: m.id, seen: false }).execute();
  return th;
}

async function call<T = Record<string, unknown>>(p: Principal, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as T };
}

interface Summary {
  id: string;
  lastMessageAt: string;
  snoozedUntil: string | null;
  wokeAt: string | null;
}
type Page = { items: Summary[]; nextCursor: string | null };
interface ActionAnswer {
  items: Summary[];
  undo: { token: string } | null;
}

const act = (p: Principal, body: Record<string, unknown>) => call<ActionAnswer>(p, "POST", "/threads/actions", body);
const list = async (b: Box, view: string, extra = "") => {
  const r = await call<Page>(b.p, "GET", `/threads?view=${view}&mailboxId=${b.id}${extra}`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body;
};
const ids = (page: Page) => page.items.map((i) => i.id);
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const inboxView = async (b: Box) => (await call<{ items: { view: string; unreadCount: number; totalCount: number }[] }>(b.p, "GET", "/views")).body.items.find((v) => v.view === "inbox")!;

beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t?.close();
});

describe("snooze", () => {
  it("hides the thread from the Inbox and its counts, lists it in Snoozed soonest first, and unsnooze puts it back on top", async () => {
    const b = await box("snooze1@example.test");
    const [t1, t2, t3] = [await thread(b, 1), await thread(b, 2), await thread(b, 3)];
    expect(ids(await list(b, "inbox"))).toEqual([t3, t2, t1]);
    expect(await inboxView(b)).toMatchObject({ unreadCount: 3, totalCount: 3 });

    const later = inHours(5);
    const sooner = inHours(2);
    const r = await act(b.p, { action: "snooze", threadIds: [t3], until: later });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([expect.objectContaining({ id: t3, snoozedUntil: later })]);
    expect(r.body.undo).not.toBeNull();
    await act(b.p, { action: "snooze", threadIds: [t1], until: sooner });

    expect(ids(await list(b, "inbox"))).toEqual([t2]);
    expect((await call<{ threads: number }>(b.p, "GET", `/threads/count?view=inbox&mailboxId=${b.id}`)).body.threads).toBe(1);
    expect(await inboxView(b)).toMatchObject({ unreadCount: 1, totalCount: 1 });
    const inboxFolder = (await call<{ items: { id: string; unreadCount: number }[] }>(b.p, "GET", `/folders?mailboxId=${b.id}`)).body.items.find((f) => f.id === b.inbox)!;
    expect(inboxFolder.unreadCount).toBe(1);
    // Unread (Inbox + unread=true) leaves them out too; Snoozed lists them, soonest first.
    expect(ids(await list(b, "inbox", "&unread=true"))).toEqual([t2]);
    const snoozed = await list(b, "snoozed");
    expect(snoozed.items.map((i) => [i.id, i.snoozedUntil])).toEqual([
      [t1, sooner],
      [t3, later],
    ]);
    // Keyset paging in wake order.
    const p1 = await list(b, "snoozed", "&limit=1");
    expect(ids(p1)).toEqual([t1]);
    expect(ids(await list(b, "snoozed", `&limit=1&cursor=${p1.nextCursor}`))).toEqual([t3]);
    // The thread itself says so.
    expect((await call<{ snoozedUntil: string | null }>(b.p, "GET", `/threads/${t1}`)).body.snoozedUntil).toBe(sooner);

    // Unsnooze: back in the Inbox, on top (its sort time is the unsnooze), not in Snoozed.
    const before = Date.now();
    const u = await act(b.p, { action: "unsnooze", threadIds: [t1] });
    expect(u.body.items[0]).toMatchObject({ id: t1, snoozedUntil: null });
    const inbox = await list(b, "inbox");
    expect(ids(inbox)).toEqual([t1, t2]);
    expect(Date.parse(inbox.items[0]!.lastMessageAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(ids(await list(b, "snoozed"))).toEqual([t3]);
    // Unsnoozing a thread that is not snoozed changes nothing: no undo.
    expect((await act(b.p, { action: "unsnooze", threadIds: [t2] })).body.undo).toBeNull();
  });

  it("undo puts back the state before the action, a re-snooze included; each change is a change record", async () => {
    const b = await box("snooze2@example.test");
    const th = await thread(b, 1);
    const first = inHours(1);
    await act(b.p, { action: "snooze", threadIds: [th], until: first });
    const seq = (await sql<{ s: string }>`select coalesce(max(seq), 0) as s from changes`.execute(t.t.db)).rows[0]!.s;
    const again = await act(b.p, { action: "snooze", threadIds: [th], until: inHours(48) });
    expect((await sql<{ n: string }>`select count(*) as n from changes where seq > ${seq} and entity = 'thread' and entity_id = ${th}`.execute(t.t.db)).rows[0]!.n).toBe("1");
    const restored = await act(b.p, { action: "restore", undoToken: again.body.undo!.token });
    expect(restored.status).toBe(200);
    expect(restored.body.items).toEqual([expect.objectContaining({ id: th, snoozedUntil: first })]);
    // The first snooze undone: back in the Inbox where it was (no wake time).
    const firstUndo = await act(b.p, { action: "snooze", threadIds: [th], until: inHours(3) });
    await act(b.p, { action: "restore", undoToken: firstUndo.body.undo!.token });
    const row = await t.t.db.selectFrom("threads").select(["snoozed_until", "snoozed_at", "woke_at"]).where("id", "=", th).executeTakeFirstOrThrow();
    expect(row.snoozed_until?.toISOString()).toBe(first);
    expect(row.woke_at).toBeNull();
  });

  it("trash ends a snooze, and its undo brings back both the messages and the snooze", async () => {
    const b = await box("snooze3@example.test");
    const th = await thread(b, 1);
    const until = inHours(4);
    await act(b.p, { action: "snooze", threadIds: [th], until });
    const trashed = await act(b.p, { action: "trash", threadIds: [th] });
    expect(trashed.body.items[0]).toMatchObject({ id: th, snoozedUntil: null });
    expect(ids(await list(b, "snoozed"))).toEqual([]);
    expect(ids(await list(b, "trash"))).toEqual([th]);
    const back = await act(b.p, { action: "restore", undoToken: trashed.body.undo!.token });
    expect(back.body.items[0]).toMatchObject({ id: th, snoozedUntil: until });
    expect(ids(await list(b, "snoozed"))).toEqual([th]);
    expect(ids(await list(b, "inbox"))).toEqual([]);
  });

  it("validates the wake time and refuses until with other actions", async () => {
    const b = await box("snooze4@example.test");
    const th = await thread(b, 1);
    const issue = async (body: Record<string, unknown>) => {
      const r = await call<{ error: { details: { field: string; issue: string }[] } }>(b.p, "POST", "/threads/actions", body);
      expect(r.status).toBe(400);
      return r.body.error.details[0];
    };
    expect(await issue({ action: "snooze", threadIds: [th] })).toMatchObject({ field: "until" });
    expect(await issue({ action: "snooze", threadIds: [th], until: new Date(Date.now() - 60_000).toISOString() })).toEqual({ field: "until", issue: "in_past" });
    expect(await issue({ action: "snooze", threadIds: [th], until: new Date(Date.now() + 6 * 366 * 86_400_000).toISOString() })).toEqual({ field: "until", issue: "too_far" });
    expect(await issue({ action: "snooze", threadIds: [th], until: "tomorrow" })).toMatchObject({ field: "until" });
    expect(await issue({ action: "archive", threadIds: [th], until: inHours(1) })).toEqual({ field: "until", issue: "only_snooze" });
    expect((await t.t.db.selectFrom("threads").select("snoozed_until").where("id", "=", th).executeTakeFirstOrThrow()).snoozed_until).toBeNull();
  });

  it("another user cannot snooze, unsnooze or see the snooze of someone else's thread", async () => {
    const a = await box("snooze5a@example.test");
    const other = await box("snooze5b@example.test");
    const th = await thread(a, 1);
    expect((await act(other.p, { action: "snooze", threadIds: [th], until: inHours(1) })).status).toBe(404);
    expect((await t.t.db.selectFrom("threads").select("snoozed_until").where("id", "=", th).executeTakeFirstOrThrow()).snoozed_until).toBeNull();
    const mine = await act(a.p, { action: "snooze", threadIds: [th], until: inHours(1) });
    expect((await act(other.p, { action: "unsnooze", threadIds: [th] })).status).toBe(404);
    expect((await act(other.p, { action: "restore", undoToken: mine.body.undo!.token })).status).toBe(404);
    expect(ids((await call<Page>(other.p, "GET", "/threads?view=snoozed")).body)).toEqual([]);
    expect((await t.t.db.selectFrom("threads").select("snoozed_until").where("id", "=", th).executeTakeFirstOrThrow()).snoozed_until).not.toBeNull();
  });

  it("a woken thread sorts on top of the Inbox by its wake time until newer mail", async () => {
    const b = await box("snooze6@example.test");
    const old = await thread(b, 1);
    const newer = await thread(b, 2);
    await sql`update threads set woke_at = ${new Date(base + 10 * 60_000)} where id = ${old}`.execute(t.t.db);
    const page = await list(b, "inbox");
    expect(ids(page)).toEqual([old, newer]);
    expect(page.items[0]!.lastMessageAt).toBe(new Date(base + 10 * 60_000).toISOString());
    // Paging across the woken row keeps the order.
    const p1 = await list(b, "inbox", "&limit=1");
    expect(ids(await list(b, "inbox", `&limit=1&cursor=${p1.nextCursor}`))).toEqual([newer]);
    // The Archive-like views and Unread keep the message time.
    expect(ids(await list(b, "inbox", "&unread=true"))).toEqual([newer, old]);
  });

  it("wokeAt is set only while the wake time explains the Inbox position (list and detail)", async () => {
    const b = await box("snooze7@example.test");
    const th = await thread(b, 1);
    const other = await thread(b, 2);
    const wake = new Date(base + 10 * 60_000);
    const wokeOf = async (id: string) => (await list(b, "inbox")).items.find((i) => i.id === id)?.wokeAt;
    const detailOf = async (id: string) => (await call<{ wokeAt: string | null }>(b.p, "GET", `/threads/${id}`)).body.wokeAt;
    // Never snoozed: null.
    expect([await wokeOf(th), await detailOf(th)]).toEqual([null, null]);
    // Woken, no newer mail: the wake time, on top.
    await sql`update threads set woke_at = ${wake} where id = ${th}`.execute(t.t.db);
    expect([await wokeOf(th), await detailOf(th)]).toEqual([wake.toISOString(), wake.toISOString()]);
    expect(await wokeOf(other)).toBeNull();
    // Newer mail than the wake: the position is the mail's again, so no wake time.
    await sql`update threads set last_message_at = ${new Date(base + 20 * 60_000)} where id = ${th}`.execute(t.t.db);
    expect([await wokeOf(th), await detailOf(th)]).toEqual([null, null]);
    await sql`update threads set last_message_at = ${new Date(base + 1 * 60_000)} where id = ${th}`.execute(t.t.db);
    // Snoozed again: not in the Inbox list; the detail has no wake time either.
    await act(b.p, { action: "snooze", threadIds: [th], until: new Date(Date.now() + 3600_000).toISOString() });
    expect(await detailOf(th)).toBeNull();
    // Unsnooze is a wake now: on top with its time.
    const un = await act(b.p, { action: "unsnooze", threadIds: [th] });
    expect(un.body.items[0]!.wokeAt).not.toBeNull();
    expect(await detailOf(th)).toBe(un.body.items[0]!.wokeAt);
    // Moved out of the Inbox (trash): the wake no longer explains a position.
    await act(b.p, { action: "trash", threadIds: [th] });
    expect(await detailOf(th)).toBeNull();
  });
});
