import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// TASK-065 (ADR-083): scheduled send over the outbox. Synthetic rows and example.test addresses only.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
async function call(p: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json & { items: Json[]; error: { details: Json[] } } };
}

async function user(userId?: string): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@sched.test`, ...(userId ? { userId } : {}) });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}

async function draft(u: { p: Principal; mailbox: string }, subject = "Plan"): Promise<string> {
  const r = await call(u.p, "POST", "drafts", { mailboxId: u.mailbox, to: [{ name: "Ana", address: "ana@rcpt.test" }], cc: [{ address: "bo@rcpt.test" }], bcc: [], subject, html: "<p>x</p>", text: "x", attachmentIds: [], });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const job = async (outboxId: string) => t.t.db.selectFrom("mail_jobs").select(["state", "run_after", "last_error_code"]).where("dedupe_key", "=", `outbox:${outboxId}`).executeTakeFirstOrThrow();
const row = async (outboxId: string) => t.t.db.selectFrom("outbox").select(["state", "send_at", "scheduled", "last_error_code"]).where("id", "=", outboxId).executeTakeFirstOrThrow();
const draftChanges = async (u: { p: Principal }, draftId: string) => Number((await t.t.db.selectFrom("changes").select(sql<string>`count(*)`.as("n")).where("user_id", "=", u.p.userId).where("entity", "=", "draft").where("entity_id", "=", draftId).executeTakeFirstOrThrow()).n);

describe("scheduled send (TASK-065)", () => {
  it("schedules at the chosen time, lists it in Načrtovano, moves the time with its job, sends now, never twice", async () => {
    const u = await user();
    const id = await draft(u);
    const changesBefore = await draftChanges(u, id);
    const at = new Date(Date.now() + 2 * HOUR);
    at.setMilliseconds(123);
    const r = await call(u.p, "POST", `drafts/${id}/send`, { sendAt: at.toISOString() });
    expect(r.status).toBe(201);
    expect(r.body.sendAt).toBe(at.toISOString());
    const outboxId = r.body.outboxId as string;
    expect(await row(outboxId)).toMatchObject({ state: "scheduled", scheduled: true });
    expect([(await job(outboxId)).state, (await job(outboxId)).run_after.toISOString()]).toEqual(["queued", at.toISOString()]);
    // Every device hears of it (the draft leaves Osnutki); frozen like any send: no edit, no second send.
    expect(await draftChanges(u, id)).toBe(changesBefore + 1);
    expect((await call(u.p, "PUT", `drafts/${id}`, { mailboxId: u.mailbox, to: [], cc: [], bcc: [], subject: "x", html: "", text: "", attachmentIds: [], version: 1 })).status).toBe(409);
    expect((await call(u.p, "POST", `drafts/${id}/send`, { sendAt: inMs(HOUR) })).status).toBe(409);

    const list = await call(u.p, "GET", "outbox");
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([{ id: outboxId, draftId: id, mailboxId: u.mailbox, state: "scheduled", sendAt: at.toISOString(), errorCode: null, subject: "Plan", to: [{ name: "Ana", address: "ana@rcpt.test" }, { name: null, address: "bo@rcpt.test" }], recipients: 2 }]);

    // A new time: the row and its queued job move together, earlier or later.
    const later = new Date(Date.now() + 3 * DAY).toISOString();
    const moved = await call(u.p, "PATCH", `outbox/${outboxId}`, { sendAt: later });
    expect([moved.status, moved.body.sendAt, moved.body.state]).toEqual([200, later, "scheduled"]);
    expect((await job(outboxId)).run_after.toISOString()).toBe(later);
    const sooner = inMs(10 * 60_000);
    expect((await call(u.p, "PATCH", `outbox/${outboxId}`, { sendAt: sooner })).status).toBe(200);
    expect((await job(outboxId)).run_after.toISOString()).toBe(sooner);

    // Pošlji zdaj: due at once; then it can no longer be moved or cancelled (the worker may have taken it).
    const now = await call(u.p, "POST", `outbox/${outboxId}/send-now`);
    expect(now.status).toBe(200);
    expect(Math.abs(new Date(now.body.sendAt as string).getTime() - Date.now())).toBeLessThan(5000);
    expect((await job(outboxId)).run_after.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    for (const [method, path, body] of [["PATCH", `outbox/${outboxId}`, { sendAt: inMs(HOUR) }], ["POST", `outbox/${outboxId}/send-now`, undefined], ["DELETE", `outbox/${outboxId}`, undefined]] as const) {
      const late = await call(u.p, method, path, body);
      expect([late.status, late.body.error.details]).toEqual([409, [{ field: "id", issue: "expired" }]]);
    }
    // One outbox row and one job for the draft, whatever was changed.
    expect(Number((await t.t.db.selectFrom("outbox").select(sql<string>`count(*)`.as("n")).where("draft_id", "=", id).executeTakeFirstOrThrow()).n)).toBe(1);
  });

  it("exact limits: up to 60 s past sends at once, 365 days ahead at most, exactly one of undoSeconds and sendAt", async () => {
    const u = await user();
    const refused = async (body: Json, issue: string) => {
      const r = await call(u.p, "POST", `drafts/${await draft(u)}/send`, body);
      expect([r.status, r.body.error.details]).toEqual([400, [{ field: "sendAt", issue }]]);
    };
    await refused({ sendAt: inMs(-90_000) }, "past");
    await refused({ sendAt: inMs(366 * DAY) }, "too_far");
    await refused({ sendAt: inMs(HOUR), undoSeconds: 5 }, "undo_seconds_or_send_at");
    await refused({}, "undo_seconds_or_send_at");
    expect((await call(u.p, "POST", `drafts/${await draft(u)}/send`, { sendAt: "tomorrow" })).status).toBe(400);
    expect((await call(u.p, "POST", `drafts/${await draft(u)}/send`, { sendAt: "2026-13-01T08:00:00Z" })).status).toBe(400);
    // 30 s in the past (a slow device clock): sent at once, not refused.
    const past = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { sendAt: inMs(-30_000) });
    expect(past.status).toBe(201);
    expect(Math.abs(new Date(past.body.sendAt as string).getTime() - Date.now())).toBeLessThan(5000);
    const far = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { sendAt: inMs(365 * DAY - 60_000) });
    expect(far.status).toBe(201);
    // The same limits for a new time; an undo-window send has no time to change.
    expect((await call(u.p, "PATCH", `outbox/${far.body.outboxId}`, { sendAt: inMs(366 * DAY) })).body.error.details).toEqual([{ field: "sendAt", issue: "too_far" }]);
    expect((await call(u.p, "PATCH", `outbox/${far.body.outboxId}`, { sendAt: inMs(-120_000) })).body.error.details).toEqual([{ field: "sendAt", issue: "past" }]);
    const undo = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { undoSeconds: 30 });
    const patch = await call(u.p, "PATCH", `outbox/${undo.body.outboxId}`, { sendAt: inMs(HOUR) });
    expect([patch.status, patch.body.error.details]).toEqual([409, [{ field: "id", issue: "not_scheduled" }]]);
    expect((await call(u.p, "GET", "outbox")).body.items.map((i) => i.id)).not.toContain(undo.body.outboxId);
    expect((await row(undo.body.outboxId as string)).scheduled).toBe(false);
  });

  it("cancel puts the draft back (editable, a change for every device); failed ones stay listed until sent again or deleted", async () => {
    const u = await user();
    const id = await draft(u);
    const s = await call(u.p, "POST", `drafts/${id}/send`, { sendAt: inMs(DAY) });
    const before = await draftChanges(u, id);
    expect((await call(u.p, "DELETE", `outbox/${s.body.outboxId}`)).status).toBe(204);
    expect(await draftChanges(u, id)).toBe(before + 1);
    expect([(await row(s.body.outboxId as string)).state, (await job(s.body.outboxId as string)).state]).toEqual(["cancelled", "done"]);
    expect((await call(u.p, "GET", "outbox")).body.items).toEqual([]);
    expect((await call(u.p, "PUT", `drafts/${id}`, { mailboxId: u.mailbox, to: [{ address: "ana@rcpt.test" }], cc: [], bcc: [], subject: "Edited", html: "", text: "", attachmentIds: [], version: 1 })).status).toBe(200);

    // The worker ended it as failed (e.g. a refused login): listed with the reason; the draft is editable.
    const again = await call(u.p, "POST", `drafts/${id}/send`, { sendAt: inMs(DAY) });
    await t.t.db.updateTable("outbox").set({ state: "failed", last_error_code: "smtp_auth" }).where("id", "=", again.body.outboxId as string).execute();
    expect((await call(u.p, "GET", "outbox")).body.items).toMatchObject([{ id: again.body.outboxId, state: "failed", errorCode: "smtp_auth" }]);
    // Sent again (a new row): the old failure is no longer listed.
    const third = await call(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 30 });
    expect(third.status).toBe(201);
    expect((await call(u.p, "GET", "outbox")).body.items).toEqual([]);
    // A failure whose draft was deleted is not listed either.
    const other = await draft(u, "Other");
    const failed = await call(u.p, "POST", `drafts/${other}/send`, { sendAt: inMs(DAY) });
    await t.t.db.updateTable("outbox").set({ state: "failed", last_error_code: "smtp_rejected" }).where("id", "=", failed.body.outboxId as string).execute();
    expect((await call(u.p, "GET", "outbox")).body.items).toHaveLength(1);
    expect((await call(u.p, "DELETE", `drafts/${other}`)).status).toBe(204);
    expect((await call(u.p, "GET", "outbox")).body.items).toEqual([]);
  });

  it("another user can neither see nor change a scheduled send", async () => {
    const a = await user();
    const b = await user();
    const s = await call(a.p, "POST", `drafts/${await draft(a)}/send`, { sendAt: inMs(DAY) });
    const outboxId = s.body.outboxId as string;
    const at = (await row(outboxId)).send_at.toISOString();
    expect((await call(b.p, "GET", "outbox")).body.items).toEqual([]);
    expect((await call(b.p, "GET", `outbox/${outboxId}`)).status).toBe(404);
    expect((await call(b.p, "PATCH", `outbox/${outboxId}`, { sendAt: inMs(HOUR) })).status).toBe(404);
    expect((await call(b.p, "POST", `outbox/${outboxId}/send-now`)).status).toBe(404);
    expect((await call(b.p, "DELETE", `outbox/${outboxId}`)).status).toBe(404);
    expect(await row(outboxId)).toMatchObject({ state: "scheduled" });
    expect((await row(outboxId)).send_at.toISOString()).toBe(at);
    expect((await job(outboxId)).state).toBe("queued");
  });

  it("removing the mailbox cancels its scheduled sends; the user's other mailboxes keep theirs", async () => {
    const u = await user();
    const further = await user(u.p.userId);
    const keep = await call(u.p, "POST", `drafts/${await draft(u)}/send`, { sendAt: inMs(DAY) });
    const gone = await call(u.p, "POST", `drafts/${await draft(further)}/send`, { sendAt: inMs(DAY) });
    expect((await call(u.p, "DELETE", `mailboxes/${further.mailbox}`)).status).toBe(204);
    expect(await row(gone.body.outboxId as string)).toMatchObject({ state: "cancelled", last_error_code: "mailbox_removed" });
    expect((await job(gone.body.outboxId as string)).state).toBe("done");
    expect(await row(keep.body.outboxId as string)).toMatchObject({ state: "scheduled" });
    expect((await call(u.p, "GET", "outbox")).body.items.map((i) => i.id)).toEqual([keep.body.outboxId]);
  });

  it("a scheduled draft's IMAP copy is not in Osnutki, its count or its conversation until the send is cancelled", async () => {
    const u = await user();
    const id = await draft(u);
    const inbox = (await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: u.mailbox, path: "INBOX", name: "INBOX", special_use: "inbox", special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow()).id;
    const drafts = (await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: u.mailbox, path: "Drafts", name: "Drafts", special_use: "drafts", special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow()).id;
    const th = (await t.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: u.mailbox, last_message_at: new Date(), message_count: 2 }).returning("id").executeTakeFirstOrThrow()).id;
    let uid = 1;
    for (const m of [{ draftId: null, folder: inbox }, { draftId: id, folder: drafts }]) {
      const msg = await t.t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: u.mailbox, identity_key: `s:${randomUUID()}`, received_at: new Date(), size: 1, seen: true, draft: !!m.draftId, draft_id: m.draftId, thread_id: th }).returning("id").executeTakeFirstOrThrow();
      await t.t.db.insertInto("message_locations").values({ folder_id: m.folder, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: msg.id, seen: true, draft: !!m.draftId }).execute();
    }
    const look = async () => {
      const list = await call(u.p, "GET", `threads?view=drafts&mailboxId=${u.mailbox}`);
      const views = await call(u.p, "GET", "views");
      const inboxList = await call(u.p, "GET", `threads?view=inbox&mailboxId=${u.mailbox}`);
      const detail = await call(u.p, "GET", `threads/${th}`);
      return {
        inDrafts: list.body.items.length,
        draftsCount: (views.body.items.find((v) => v.view === "drafts") as { totalCount: number }).totalCount,
        draftBadge: (inboxList.body.items[0] as { draftCount: number }).draftCount,
        messages: (detail.body.messages as unknown[]).length,
      };
    };
    expect(await look()).toEqual({ inDrafts: 1, draftsCount: 1, draftBadge: 1, messages: 2 });
    const s = await call(u.p, "POST", `drafts/${id}/send`, { sendAt: inMs(DAY) });
    expect(await look()).toEqual({ inDrafts: 0, draftsCount: 0, draftBadge: 0, messages: 1 });
    expect((await call(u.p, "DELETE", `outbox/${s.body.outboxId}`)).status).toBe(204);
    expect(await look()).toEqual({ inDrafts: 1, draftsCount: 1, draftBadge: 1, messages: 2 });
    // An undo-window send leaves it where it is (as before).
    await call(u.p, "POST", `drafts/${id}/send`, { undoSeconds: 30 });
    expect(await look()).toEqual({ inDrafts: 1, draftsCount: 1, draftBadge: 1, messages: 2 });
  });
});
