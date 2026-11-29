import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { IN_PROGRESS_LEASE_SECONDS, requestHash } from "../idempotency/idempotency.interceptor.js";
import { SEND_LIMITS } from "./outbox.service.js";

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
async function call(p: Principal | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...(p ? asPrincipal(p) : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Json };
}

async function user(): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@send.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}

const draftBody = (mailboxId: string, over: Json = {}) => ({ mailboxId, to: [{ address: "ana@rcpt.example" }], cc: [], bcc: [], subject: "Hi", html: "<p>Hi</p>", text: "Hi", attachmentIds: [], ...over });
async function draft(u: { p: Principal; mailbox: string }, over: Json = {}): Promise<string> {
  const r = await call(u.p, "POST", "drafts", draftBody(u.mailbox, over));
  expect(r.status).toBe(201);
  return r.body.id as string;
}

const sendJobs = (mailbox: string) =>
  t.t.db.selectFrom("mail_jobs").select(["kind", "payload", "state", "run_after", "last_error_code"]).where("mailbox_id", "=", mailbox).where("kind", "=", "outbox.send").execute();

describe("POST /drafts/:id/send, GET/DELETE /outbox/:id", () => {
  it("schedules after the undo window, freezes the draft, undo unfreezes it", async () => {
    const u = await user();
    const id = await draft(u);
    const before = Date.now();
    const r = await call(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 20 });
    expect(r.status).toBe(201);
    const sendAt = new Date(r.body.sendAt as string).getTime();
    expect(sendAt).toBeGreaterThanOrEqual(before + 19_000);
    expect(sendAt).toBeLessThanOrEqual(Date.now() + 21_000);
    const outboxId = r.body.outboxId as string;
    const [job] = await sendJobs(u.mailbox);
    expect([job!.payload, job!.state, Math.abs(job!.run_after.getTime() - sendAt) < 1000]).toEqual([{ outboxId }, "queued", true]);
    expect((await call(u.p, "GET", `outbox/${outboxId}`)).body).toMatchObject({ id: outboxId, draftId: id, state: "scheduled", sentAt: null, errorCode: null });

    // Frozen: no edit, no delete, no second send.
    const put = await call(u.p, "PUT", `drafts/${id}`, { ...draftBody(u.mailbox), version: 1 });
    expect([put.status, (put.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "sending" }]]);
    expect((await call(u.p, "DELETE", `drafts/${id}`)).status).toBe(409);
    expect((await call(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 0 })).status).toBe(409);

    expect((await call(u.p, "DELETE", `outbox/${outboxId}`)).status).toBe(204);
    expect((await call(u.p, "GET", `outbox/${outboxId}`)).body.state).toBe("cancelled");
    expect((await sendJobs(u.mailbox)).map((j) => [j.state, j.last_error_code])).toEqual([["done", "cancelled"]]);
    const again = await call(u.p, "DELETE", `outbox/${outboxId}`);
    expect([again.status, (again.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "cancelled" }]]);
    expect((await call(u.p, "PUT", `drafts/${id}`, { ...draftBody(u.mailbox, { subject: "Edited" }), version: 1 })).status).toBe(200);
    expect((await call(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 5 })).status).toBe(201); // can be sent again
  });

  it("no undo after send_at or once the worker took it", async () => {
    const u = await user();
    const now = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 });
    const late = await call(u.p, "DELETE", `outbox/${now.body.outboxId}`);
    expect([late.status, (late.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "expired" }]]);
    const later = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 30 });
    await t.t.db.updateTable("outbox").set({ state: "sending" }).where("id", "=", later.body.outboxId as string).execute();
    const r = await call(u.p, "DELETE", `outbox/${later.body.outboxId}`);
    expect([r.status, (r.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "sending" }]]);
    // A sent draft is never sent again (until the worker has deleted it).
    const d = await draft(u);
    const s1 = await call(u.p, "POST", `drafts/${d}/send`, { undoSeconds: 0 });
    await t.t.db.updateTable("outbox").set({ state: "sent" }).where("id", "=", s1.body.outboxId as string).execute();
    const s2 = await call(u.p, "POST", `drafts/${d}/send`, { undoSeconds: 0 });
    expect([s2.status, (s2.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "sent" }]]);
  });

  it("validation: undo range, a draft without recipients, other users' drafts and outbox rows", async () => {
    const a = await user();
    const b = await user();
    const id = await draft(a);
    for (const undo of [-1, 31, 1.5, "x", "", true, "5"]) expect((await call(a.p, "POST", `drafts/${id}/send`, { undoSeconds: undo })).status).toBe(400);
    expect((await call(a.p, "POST", `drafts/${id}/send`, {})).status).toBe(400);
    const empty = await draft(a, { to: [] });
    const r = await call(a.p, "POST", `drafts/${empty}/send`, { undoSeconds: 0 });
    expect([r.status, (r.body.error as { details: Json[] }).details]).toEqual([400, [{ field: "to", issue: "required" }]]);
    expect((await call(b.p, "POST", `drafts/${id}/send`, { undoSeconds: 0 })).status).toBe(404);
    const sent = await call(a.p, "POST", `drafts/${id}/send`, { undoSeconds: 30 });
    expect((await call(b.p, "GET", `outbox/${sent.body.outboxId}`)).status).toBe(404);
    expect((await call(b.p, "DELETE", `outbox/${sent.body.outboxId}`)).status).toBe(404);
    expect((await call(a.p, "GET", `outbox/${sent.body.outboxId}`)).body.state).toBe("scheduled"); // untouched
    expect((await call(null, "POST", `drafts/${id}/send`, { undoSeconds: 0 })).status).toBe(401);
    expect(await sendJobs(b.mailbox)).toEqual([]);
  });

  it("per-user rate limit with Retry-After; cancelled sends do not count", async () => {
    const u = await user();
    const d = await draft(u);
    // Earlier sends of this user within the hour (rows only).
    const rows = Array.from({ length: SEND_LIMITS[0].sends }, () => ({ tenant_id: DEFAULT_TENANT_ID, user_id: u.p.userId, mailbox_id: u.mailbox, draft_id: d, state: "sent" as const, send_at: new Date(), recipients: 1 }));
    await t.t.db.insertInto("outbox").values(rows).execute();
    const r = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 });
    expect([r.status, (r.body.error as Json).code]).toEqual([429, "rate_limited"]);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(3500);
    await t.t.db.updateTable("outbox").set({ state: "cancelled" }).where("user_id", "=", u.p.userId).execute();
    expect((await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 })).status).toBe(201);
    // Older than an hour: only the daily limit counts.
    await t.t.db.updateTable("outbox").set({ state: "sent", created_at: sql`now() - interval '2 hours'` }).where("user_id", "=", u.p.userId).execute();
    expect((await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 })).status).toBe(201);
  });

  it("recipients per hour are limited too; undo loops hit the looser request cap; Retry-After is the longest wait", async () => {
    const u = await user();
    const d = await draft(u);
    const row = (over: Record<string, unknown>) => ({ tenant_id: DEFAULT_TENANT_ID, user_id: u.p.userId, mailbox_id: u.mailbox, draft_id: d, state: "sent" as const, send_at: new Date(), recipients: 1, ...over });
    await t.t.db.insertInto("outbox").values([row({ recipients: 100 }), row({ recipients: 100 }), row({ recipients: 100 }), row({ recipients: 100 }), row({ recipients: 100 })]).execute();
    const r = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 }); // 500 + 1 > 500 recipients
    expect(r.status).toBe(429);
    await t.t.db.deleteFrom("outbox").where("user_id", "=", u.p.userId).execute();
    await t.t.db.insertInto("outbox").values(Array.from({ length: SEND_LIMITS[0].requests }, () => row({ state: "cancelled" }))).execute();
    expect((await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 })).status).toBe(429);
    await t.t.db.deleteFrom("outbox").where("user_id", "=", u.p.userId).execute();
    // Hourly and daily both exceeded: the daily wait (from rows 23 h old) is the answer, not the hourly one.
    await t.t.db.insertInto("outbox").values(Array.from({ length: SEND_LIMITS[1].sends }, (_, i) => row({ created_at: sql`now() - interval '23 hours'` as never, recipients: 1, ...(i < SEND_LIMITS[0].sends ? { created_at: sql`now() - interval '50 minutes'` as never } : {}) }))).execute();
    const both = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 0 });
    expect(both.status).toBe(429);
    expect(Number(both.headers.get("retry-after"))).toBeGreaterThan(3500);
    expect(Number(both.headers.get("retry-after"))).toBeLessThanOrEqual(3600);
  });
});

// TASK-018c: a send racing an autosave, and a send retried with the same Idempotency-Key, never drops or doubles.
describe("send reliability (TASK-018c)", () => {
  async function keyed(p: Principal, method: string, path: string, body: unknown, key: string) {
    const res = await fetch(`${t.url}/api/v1/${path}`, { method, headers: { ...asPrincipal(p), "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  const outboxRows = (draftId: string) => t.t.db.selectFrom("outbox").select(["id", "state"]).where("draft_id", "=", draftId).execute();
  /** Holds the draft row lock in another session (as a slow request would) until `release` is called. */
  async function holdDraft(id: string) {
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const done = t.t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("drafts").select("id").where("id", "=", id).forUpdate().execute();
      locked();
      await new Promise<void>((r) => (release = r));
    });
    await isLocked;
    return { release: async () => (release(), await done) };
  }
  /** Waits until `n` other sessions wait for a row lock (the requests reached the draft row). */
  async function waiting(n: number) {
    await expect
      .poll(async () => Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`.execute(t.t.db)).rows[0]!.n), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(n);
  }

  it("a send right behind an autosave in flight waits for it and goes with the saved text", async () => {
    const u = await user();
    const id = await draft(u, { text: "first" });
    const hold = await holdDraft(id);
    const put = call(u.p, "PUT", `drafts/${id}`, { ...draftBody(u.mailbox, { text: "latest", html: "<p>latest</p>" }), version: 1 });
    await waiting(1);
    const send = keyed(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 10 }, randomUUID());
    await waiting(2);
    await hold.release();
    const [saved, sent] = await Promise.all([put, send]);
    expect([saved.status, sent.status]).toEqual([200, 201]);
    const row = await t.t.db.selectFrom("drafts").select(["text", "version"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row).toEqual({ text: "latest", version: 2 });
    expect((await outboxRows(id)).map((r) => r.state)).toEqual(["scheduled"]);
  });

  it("an autosave and a send at the same moment: the send is never lost, and a save after it is refused, not applied", async () => {
    const u = await user();
    for (let i = 0; i < 8; i++) {
      const id = await draft(u, { text: "first" });
      const [saved, sent] = await Promise.all([
        call(u.p, "PUT", `drafts/${id}`, { ...draftBody(u.mailbox, { text: `latest ${i}` }), version: 1 }),
        keyed(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 10 }, randomUUID()),
      ]);
      expect(sent.status).toBe(201);
      expect((await outboxRows(id)).map((r) => r.state)).toEqual(["scheduled"]);
      const row = await t.t.db.selectFrom("drafts").select("text").where("id", "=", id).executeTakeFirstOrThrow();
      if (saved.status === 200) expect(row.text).toBe(`latest ${i}`);
      else {
        expect([saved.status, (saved.body.error as { details: Json[] }).details]).toEqual([409, [{ field: "id", issue: "sending" }]]);
        expect(row.text).toBe("first"); // the client sees the 409 and knows the send went with the earlier text
      }
      expect((await call(u.p, "DELETE", `outbox/${sent.body.outboxId}`)).status).toBe(204);
    }
  });

  it("a retry with the same key while the first request runs is refused as in progress, then replayed: one outbox row", async () => {
    const u = await user();
    const id = await draft(u);
    const key = randomUUID();
    const hold = await holdDraft(id);
    const first = keyed(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 10 }, key);
    await waiting(1);
    const early = await keyed(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 10 }, key);
    expect([early.status, (early.body.error as Json).code]).toEqual([409, "idempotency_in_progress"]);
    expect(await outboxRows(id)).toEqual([]);
    await hold.release();
    const done = await first;
    expect(done.status).toBe(201);
    const replay = await keyed(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 10 }, key);
    expect([replay.status, replay.body.outboxId]).toEqual([201, done.body.outboxId]);
    expect((await outboxRows(id)).map((r) => r.id)).toEqual([done.body.outboxId]);
  });

  it("a key left in progress by a request cut off mid-way (deploy) is refused until its lease ends, then sends once", async () => {
    const u = await user();
    const id = await draft(u);
    const key = randomUUID();
    const body = { undoSeconds: 10 };
    // What the interceptor stores for a request that reached the api and died there: in progress, nothing scheduled.
    const route = "/api/v1/drafts/:id/send";
    await t.t.db
      .insertInto("idempotency_keys")
      .values({ tenant_id: u.p.tenantId, principal: `user:${u.p.userId}`, key, method: "POST", route, request_hash: requestHash("POST", route, `/api/v1/drafts/${id}/send`, body) })
      .execute();
    const stuck = await keyed(u.p, "POST", `drafts/${id}/send`, body, key);
    expect([stuck.status, (stuck.body.error as Json).code]).toEqual([409, "idempotency_in_progress"]);
    expect(await outboxRows(id)).toEqual([]);
    // The client keeps retrying with the same key; once the lease is over the key is claimed again and the send runs.
    await sql`update idempotency_keys set created_at = now() - make_interval(secs => ${IN_PROGRESS_LEASE_SECONDS + 1}) where key = ${key}`.execute(t.t.db);
    const retry = await keyed(u.p, "POST", `drafts/${id}/send`, body, key);
    expect(retry.status).toBe(201);
    const again = await keyed(u.p, "POST", `drafts/${id}/send`, body, key);
    expect([again.status, again.body.outboxId]).toEqual([201, retry.body.outboxId]);
    expect((await outboxRows(id)).map((r) => r.id)).toEqual([retry.body.outboxId]);
  });
});
