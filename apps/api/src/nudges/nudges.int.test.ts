import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, nudgeCandidates, storeNudgeVerdicts } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// Reply reminders (TASK-064, ADR-082): list, dismiss, settings, and the moves that close a reminder. Synthetic rows as
// the sync stores them; the reminders are made by the same db functions the worker uses.

let t: IntApp;
let uid = 1;
const DAY = 86_400_000;

interface Box {
  p: Principal;
  mailboxId: string;
  inbox: string;
  sent: string;
  trash: string;
}

type Json = Record<string, unknown> & { items?: { id: string; messageId: string; sentAt: string; thread: { id: string; mailboxId: string; folderIds: string[] } }[]; days?: number };
async function call(as: Principal | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(as ? asPrincipal(as) : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
}

async function box(userId?: string): Promise<Box> {
  const mailboxId = await createTestMailbox(t.t.db, userId ? { userId } : {});
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const folder = async (path: string, role: "inbox" | "sent" | "trash") =>
    (
      await t.t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailboxId, inbox: await folder("INBOX", "inbox"), sent: await folder("Sent", "sent"), trash: await folder("Trash", "trash") };
}

/** A conversation: a received message 5 days ago, the user's answer 3.5 days ago (in Sent and, Gmail-like, the Inbox). */
async function waiting(b: Box) {
  const th = await t.t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: b.mailboxId, last_message_at: new Date(Date.now() - 3.5 * DAY), message_count: 2 })
    .returning("id")
    .executeTakeFirstOrThrow();
  const msg = async (daysAgo: number, folder: string, from: string) => {
    const row = await t.t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: b.mailboxId,
        identity_key: `m:${randomUUID()}`,
        received_at: new Date(Date.now() - daysAgo * DAY),
        size: 1,
        thread_id: th.id,
        subject: "Synthetic",
        from_addrs: JSON.stringify([{ name: "", address: from }]),
        to_addrs: JSON.stringify([{ name: "", address: "ana@example.org" }]),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: folder, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id }).execute();
    return row.id;
  };
  await msg(5, b.inbox, "ana@example.org");
  const sent = await msg(3.5, b.sent, "me@example.test");
  return { threadId: th.id, sent };
}

/** What the worker does: every due candidate becomes an active reminder. */
async function workerPass() {
  await storeNudgeVerdicts(t.t.db, (await nudgeCandidates(t.t.db)).map((candidate) => ({ candidate, reason: null })));
}

beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t?.close();
});

describe("GET /api/v1/nudges", () => {
  it("lists the caller's reminders with the conversation's summary; another user sees none of them", async () => {
    const a = await box();
    const c = await waiting(a);
    await workerPass();
    const res = await call(a.p, "GET", "/nudges");
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    const n = res.body.items![0]!;
    expect(n).toMatchObject({ messageId: c.sent, thread: { id: c.threadId, mailboxId: a.mailboxId } });
    expect(Math.round((Date.now() - Date.parse(n.sentAt)) / 3_600_000)).toBe(84);
    const b = await box();
    expect((await call(b.p, "GET", "/nudges")).body.items).toEqual([]);
    // Another user's mailbox as the scope: 404, like GET /threads.
    expect((await call(b.p, "GET", `/nudges?mailboxId=${a.mailboxId}`)).status).toBe(404);
    expect((await call(null, "GET", "/nudges")).status).toBe(401);
  });

  it("limits to one mailbox or a domain group of the caller", async () => {
    const a = await box();
    const second = await box(a.p.userId);
    const c1 = await waiting(a);
    const c2 = await waiting(second);
    await workerPass();
    const ids = async (q: string) => (await call(a.p, "GET", `/nudges${q}`)).body.items!.map((i) => i.thread.id).sort();
    expect(await ids("")).toEqual([c1.threadId, c2.threadId].sort());
    expect(await ids(`?mailboxId=${second.mailboxId}`)).toEqual([c2.threadId]);
    expect(await ids("?domain=test.example")).toEqual([c1.threadId, c2.threadId].sort());
    expect((await call(a.p, "GET", "/nudges?domain=nowhere.example")).status).toBe(404);
  });

  it("goes at once when an answer arrives or the conversation goes to Trash (before the worker clears it)", async () => {
    const a = await box();
    const answered = await waiting(a);
    const trashed = await waiting(a);
    await workerPass();
    expect((await call(a.p, "GET", "/nudges")).body.items).toHaveLength(2);
    const reply = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailboxId, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1, thread_id: answered.threadId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: a.inbox, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: reply.id }).execute();
    await t.t.db.updateTable("message_locations").set({ folder_id: a.trash }).where("message_id", "=", trashed.sent).execute();
    expect((await call(a.p, "GET", "/nudges")).body.items).toEqual([]);
  });
});

describe("PUT /api/v1/nudges/:id/dismissal", () => {
  it("dismisses the caller's own reminder for good (idempotent, a change record for other devices); 404 for another user", async () => {
    const a = await box();
    const c = await waiting(a);
    await workerPass();
    const id = (await call(a.p, "GET", "/nudges")).body.items![0]!.id;
    const b = await box();
    expect((await call(b.p, "PUT", `/nudges/${id}/dismissal`)).status).toBe(404);
    expect((await call(a.p, "GET", "/nudges")).body.items).toHaveLength(1);
    expect((await call(a.p, "PUT", `/nudges/${id}/dismissal`)).status).toBe(204);
    expect((await call(a.p, "PUT", `/nudges/${id}/dismissal`)).status).toBe(204);
    expect((await call(a.p, "GET", "/nudges")).body.items).toEqual([]);
    // One for the reminder appearing (worker), one for its dismissal; the repeated PUT records nothing.
    const changes = await t.t.db.selectFrom("changes").select(["entity", "entity_id"]).where("user_id", "=", a.p.userId).where("entity_id", "=", c.threadId).execute();
    expect(changes).toEqual([
      { entity: "thread", entity_id: c.threadId },
      { entity: "thread", entity_id: c.threadId },
    ]);
    // Once per message: the next worker pass does not bring it back.
    await workerPass();
    expect((await call(a.p, "GET", "/nudges")).body.items).toEqual([]);
    expect((await call(a.p, "PUT", `/nudges/not-a-uuid/dismissal`)).status).toBe(400);
    expect((await call(a.p, "PUT", `/nudges/${randomUUID()}/dismissal`)).status).toBe(404);
  });

  it("archiving, deleting or moving the conversation closes its reminder; marking it read does not", async () => {
    const a = await box();
    const archived = await waiting(a);
    const trashed = await waiting(a);
    const read = await waiting(a);
    await workerPass();
    expect((await call(a.p, "POST", "/threads/actions", { threadIds: [read.threadId], action: "markRead" })).status).toBe(200);
    // Archive takes only the Inbox copy (the answer stays in Sent), so without the dismissal it would come back.
    expect((await call(a.p, "POST", "/threads/actions", { threadIds: [archived.threadId], action: "archive" })).status).toBe(200);
    expect((await call(a.p, "POST", "/threads/actions", { threadIds: [trashed.threadId], action: "trash" })).status).toBe(200);
    expect((await call(a.p, "GET", "/nudges")).body.items!.map((i) => i.thread.id)).toEqual([read.threadId]);
    const states = await t.t.db.selectFrom("reply_nudges").select(["message_id", "state"]).where("user_id", "=", a.p.userId).execute();
    expect(new Map(states.map((s) => [s.message_id, s.state]))).toEqual(
      new Map([
        [archived.sent, "dismissed"],
        [trashed.sent, "dismissed"],
        [read.sent, "active"],
      ]),
    );
    // Back to the Inbox (undo or "Move to Inbox") does not bring a closed reminder back.
    expect((await call(a.p, "POST", "/threads/actions", { threadIds: [archived.threadId], action: "moveToInbox" })).status).toBe(200);
    expect((await call(a.p, "GET", "/nudges")).body.items!.map((i) => i.thread.id)).toEqual([read.threadId]);
  });
});

describe("GET/PUT /api/v1/nudges/settings", () => {
  it("defaults to 3 days; takes 0, 2, 3, 5, 7 only; off clears the reminders shown now", async () => {
    const a = await box();
    await waiting(a);
    await workerPass();
    expect((await call(a.p, "GET", "/nudges/settings")).body).toEqual({ days: 3 });
    expect((await call(a.p, "PUT", "/nudges/settings", { days: 4 })).status).toBe(400);
    expect((await call(a.p, "PUT", "/nudges/settings", { days: "3" })).status).toBe(400);
    expect((await call(a.p, "PUT", "/nudges/settings", { days: 5 })).body).toEqual({ days: 5 });
    expect((await call(a.p, "GET", "/nudges/settings")).body).toEqual({ days: 5 });
    expect((await call(a.p, "GET", "/nudges")).body.items).toHaveLength(1);
    expect((await call(a.p, "PUT", "/nudges/settings", { days: 0 })).body).toEqual({ days: 0 });
    expect((await call(a.p, "GET", "/nudges")).body.items).toEqual([]);
    const state = await t.t.db.selectFrom("reply_nudges").select("state").where("user_id", "=", a.p.userId).execute();
    expect(state).toEqual([{ state: "cleared" }]);
    // Another user's setting is untouched.
    const b = await box();
    expect((await call(b.p, "GET", "/nudges/settings")).body).toEqual({ days: 3 });
  });
});
