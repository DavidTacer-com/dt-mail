import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, listenChannel, parseSyncNowPayload, sql, SYNC_NOW_CHANNEL, type ChangeListener } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { SYNC_NOW_WINDOW } from "./sync-now.service.js";

// TASK-071 (ADR-086): POST /api/v1/mailboxes/sync-now. Auth, only the caller's own mailboxes, paused ones not sent,
// one notice per user per window (shortened here to 1.5 s), and the notice the worker hears on `dt_sync_now`.

const WINDOW_MS = 1_500;
let t: IntApp;
let listener: ChangeListener;
const heard: string[][] = [];

beforeAll(async () => {
  t = await createIntApp([], { overrides: [[SYNC_NOW_WINDOW, WINDOW_MS]] });
  let ready!: () => void;
  const up = new Promise<void>((r) => (ready = r));
  listener = listenChannel(SYNC_NOW_CHANNEL, { env: t.t.env, onPayload: (p) => heard.push(parseSyncNowPayload(p)), onState: (s) => s === "up" && ready() });
  await up;
});
afterAll(async () => {
  await listener.close();
  await t.close();
});

type Json = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };
async function call(p: Principal | null, body: unknown = {}, contentType = "application/json") {
  const res = await fetch(`${t.url}/api/v1/mailboxes/sync-now`, {
    method: "POST",
    headers: { ...(p ? asPrincipal(p) : {}), "content-type": contentType },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json, cache: res.headers.get("cache-control") };
}

/** A user with `n` mailboxes (the first is the primary). */
async function user(n = 1): Promise<{ p: Principal; mailboxes: string[] }> {
  const first = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@sync-now.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", first).executeTakeFirstOrThrow();
  await t.t.db.updateTable("users").set({ primary_mailbox_id: first }).where("id", "=", user_id).execute();
  const more = [];
  for (let i = 1; i < n; i++) more.push(await createTestMailbox(t.t.db, { userId: user_id, address: `${randomUUID().slice(0, 8)}@sync-now.example` }));
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailboxes: [first, ...more] };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Notices that name any of `ids`, after a later marker notice had its chance to arrive. */
async function heardFor(ids: string[]): Promise<string[][]> {
  const marker = randomUUID();
  await sql`select pg_notify(${SYNC_NOW_CHANNEL}, ${marker})`.execute(t.t.db);
  for (let i = 0; i < 100 && !heard.some((h) => h.includes(marker)); i++) await sleep(20);
  return heard.filter((h) => h.some((id) => ids.includes(id)));
}

describe("POST /api/v1/mailboxes/sync-now", () => {
  it("unauthenticated: 401, nothing sent", async () => {
    const r = await call(null);
    expect(r.status).toBe(401);
  });

  it("asks the worker for all active mailboxes of the caller, with the database time; not for paused or removed ones", async () => {
    const a = await user(4);
    const [m1, m2, paused, removed] = a.mailboxes as [string, string, string, string];
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", paused).execute();
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", removed).execute();
    const before = Date.now();
    const r = await call(a.p);
    expect(r.status).toBe(202);
    expect(r.cache).toBe("no-store");
    expect(r.body).toEqual({ requestedAt: expect.any(String), mailboxIds: [m1, m2], paused: [paused], coalesced: false });
    expect(Math.abs(Date.parse(r.body.requestedAt as string) - before)).toBeLessThan(5_000);
    expect(await heardFor(a.mailboxes)).toEqual([[m1, m2]]);
  });

  it("a second request within the window sends nothing and returns the earlier answer; after the window a new one goes", async () => {
    const a = await user();
    const [first, second, third] = await Promise.all([call(a.p), call(a.p), call(a.p)]);
    const answers = [first, second, third].map((r) => r.body);
    expect([first.status, second.status, third.status]).toEqual([202, 202, 202]);
    expect(answers.filter((b) => b.coalesced === false)).toHaveLength(1);
    expect(new Set(answers.map((b) => b.requestedAt)).size).toBe(1);
    expect(await heardFor(a.mailboxes)).toHaveLength(1);
    await sleep(WINDOW_MS + 100);
    const later = await call(a.p);
    expect(later.body.coalesced).toBe(false);
    expect(Date.parse(later.body.requestedAt as string)).toBeGreaterThan(Date.parse(first.body.requestedAt as string));
    expect(await heardFor(a.mailboxes)).toHaveLength(2);
  });

  it("the window is per user: another user's request is not coalesced with it", async () => {
    const [a, b] = [await user(), await user()];
    expect((await call(a.p)).body.coalesced).toBe(false);
    expect((await call(b.p)).body.coalesced).toBe(false);
    expect(await heardFor([...a.mailboxes, ...b.mailboxes])).toEqual([a.mailboxes, b.mailboxes]);
  });

  it("one mailbox of the caller: only that one; another user's, a removed or an unknown one: 404 and nothing sent", async () => {
    const a = await user(2);
    const b = await user();
    const foreign = await call(a.p, { mailboxId: b.mailboxes[0] });
    expect([foreign.status, foreign.body.error?.code]).toEqual([404, "not_found"]);
    expect((await call(a.p, { mailboxId: randomUUID() })).status).toBe(404);
    expect(await heardFor(b.mailboxes)).toEqual([]);
    // The refused ones used no window: the caller's own request still goes.
    const own = await call(a.p, { mailboxId: a.mailboxes[1] });
    expect([own.status, own.body.mailboxIds, own.body.coalesced]).toEqual([202, [a.mailboxes[1]], false]);
    expect(await heardFor(a.mailboxes)).toEqual([[a.mailboxes[1]]]);
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", a.mailboxes[1]!).execute();
    await sleep(WINDOW_MS + 100);
    expect((await call(a.p, { mailboxId: a.mailboxes[1] })).status).toBe(404);
  });

  it("validation: a malformed id or another content type: 400", async () => {
    const a = await user();
    const bad = await call(a.p, { mailboxId: "not-a-uuid" });
    expect([bad.status, bad.body.error?.code]).toEqual([400, "validation_failed"]);
    expect((await call(a.p, {}, "text/plain")).status).toBe(400);
    expect(await heardFor(a.mailboxes)).toEqual([]);
  });

  it("a user whose only mailbox is paused gets an empty list, and nothing is sent", async () => {
    const a = await user();
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", a.mailboxes[0]!).execute();
    const r = await call(a.p);
    expect([r.status, r.body.mailboxIds, r.body.paused]).toEqual([202, [], a.mailboxes]);
    expect(await heardFor(a.mailboxes)).toEqual([]);
  });
});
