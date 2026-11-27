import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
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
