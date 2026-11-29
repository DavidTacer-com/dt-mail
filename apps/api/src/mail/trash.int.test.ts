import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { EMPTY_TRASH_BATCH } from "./actions.service.js";

// Delete forever and empty Trash (TASK-023-1, ADR-044). Synthetic rows as the sync stores them; the worker side is
// apps/worker/src/jobs/expunge.int.test.ts.

let t: IntApp;
let alice: Principal;
let bob: Principal;
let aliceMb = "";
let alice2Mb = "";
let bobMb = "";
let inbox = "";
let trash = "";
let trash2 = "";
let bobTrash = "";
let uid = 1;
const base = Date.UTC(2026, 9, 1);

type Body = Record<string, unknown> & { error?: { code: string } };
async function post(as: Principal | null, path: string, body: unknown): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(as ? asPrincipal(as) : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Body };
}

const userOf = async (mb: string) => (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id;

async function folder(mb: string, path: string, role: "inbox" | "trash" | null): Promise<string> {
  return (
    await t.t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 7 })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

/** A thread of messages, each in the given folders; each message gets a body and an attachment row. */
async function thread(mb: string, msgs: { in: string[] }[]) {
  const th = await t.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, last_message_at: new Date(base), message_count: msgs.length }).returning("id").executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const m of msgs) {
    const row = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, identity_key: `m:${randomUUID()}`, received_at: new Date(base), size: 1, thread_id: th.id, has_attachments: true })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(row.id);
    await t.t.db.insertInto("message_bodies").values({ message_id: row.id, tenant_id: DEFAULT_TENANT_ID, text_body: "synthetic" }).execute();
    await t.t.db.insertInto("attachments").values({ tenant_id: DEFAULT_TENANT_ID, message_id: row.id, part_id: "2", filename: "a.txt", mime: "text/plain", size: 1 }).execute();
    for (const f of m.in) await t.t.db.insertInto("message_locations").values({ folder_id: f, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id }).execute();
  }
  return { id: th.id, messages: ids };
}

const where = async (messageId: string) => (await t.t.db.selectFrom("message_locations").select("folder_id").where("message_id", "=", messageId).execute()).map((r) => r.folder_id).sort();
const exists = async (table: "messages" | "message_bodies" | "attachments", messageId: string) =>
  (await t.t.db.selectFrom(table).select("tenant_id").where(table === "messages" ? "id" : "message_id", "=", messageId).execute()).length;
const expunges = async (mb: string) => (await t.t.db.selectFrom("pending_expunges").select("uid").where("mailbox_id", "=", mb).execute()).length;
const jobs = async (mb: string) => t.t.db.selectFrom("mail_jobs").select(["kind", "state"]).where("mailbox_id", "=", mb).where("kind", "=", "writeback.expunge").execute();

beforeAll(async () => {
  t = await createIntApp();
  aliceMb = await createTestMailbox(t.t.db);
  const aliceUser = await userOf(aliceMb);
  alice2Mb = await createTestMailbox(t.t.db, { userId: aliceUser });
  bobMb = await createTestMailbox(t.t.db);
  alice = { tenantId: DEFAULT_TENANT_ID, userId: aliceUser };
  bob = { tenantId: DEFAULT_TENANT_ID, userId: await userOf(bobMb) };
  inbox = await folder(aliceMb, "INBOX", "inbox");
  trash = await folder(aliceMb, "Trash", "trash");
  trash2 = await folder(alice2Mb, "Trash", "trash");
  bobTrash = await folder(bobMb, "Trash", "trash");
});
afterAll(async () => {
  await t?.close();
});

describe("POST /api/v1/threads/actions deleteForever", () => {
  it("deletes the Trash copies locally at once (message, body, attachments), keeps other copies, queues one expunge job, no undo", async () => {
    const th = await thread(aliceMb, [{ in: [trash] }, { in: [trash, inbox] }]);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "deleteForever" });
    expect(res.status).toBe(200);
    expect(res.body.undo).toBeNull();
    // The thread still has its Inbox message; it is no longer in Trash.
    expect((res.body.items as { id: string; folderIds: string[] }[]).map((i) => [i.id, i.folderIds])).toEqual([[th.id, [inbox]]]);
    expect(await exists("messages", th.messages[0]!)).toBe(0);
    expect(await exists("message_bodies", th.messages[0]!)).toBe(0);
    expect(await exists("attachments", th.messages[0]!)).toBe(0);
    expect(await where(th.messages[1]!)).toEqual([inbox]);
    expect(await exists("attachments", th.messages[1]!)).toBe(1);
    expect(await expunges(aliceMb)).toBe(2);
    expect(await jobs(aliceMb)).toEqual([{ kind: "writeback.expunge", state: "queued" }]);
    // Change records for the client: the deleted message, the thread upsert.
    const changes = await t.t.db.selectFrom("changes").select(["entity", "entity_id", "op"]).where("user_id", "=", alice.userId).where("entity_id", "in", [th.id, ...th.messages]).orderBy("seq").execute();
    expect(changes).toEqual(
      expect.arrayContaining([
        { entity: "message", entity_id: th.messages[0], op: "delete" },
        { entity: "thread", entity_id: th.id, op: "upsert" },
      ]),
    );
  });

  it("a thread only in Trash is deleted with its last message", async () => {
    const th = await thread(aliceMb, [{ in: [trash] }]);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "deleteForever" });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    expect(await t.t.db.selectFrom("threads").select("id").where("id", "=", th.id).execute()).toEqual([]);
  });

  it("does nothing outside Trash: a thread that is only in the Inbox keeps everything", async () => {
    const th = await thread(aliceMb, [{ in: [inbox] }]);
    const before = await expunges(aliceMb);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "deleteForever" });
    expect(res.status).toBe(200);
    expect(await where(th.messages[0]!)).toEqual([inbox]);
    expect(await expunges(aliceMb)).toBe(before);
  });

  it("user B cannot delete user A's thread: 404 and A's rows are unchanged", async () => {
    const th = await thread(aliceMb, [{ in: [trash] }]);
    const res = await post(bob, "/threads/actions", { threadIds: [th.id], action: "deleteForever" });
    expect(res.status).toBe(404);
    expect(await where(th.messages[0]!)).toEqual([trash]);
    // One foreign id among own ones: the whole request is refused and nothing of B's goes either.
    const own = await thread(bobMb, [{ in: [bobTrash] }]);
    expect((await post(bob, "/threads/actions", { threadIds: [own.id, th.id], action: "deleteForever" })).status).toBe(404);
    expect(await where(own.messages[0]!)).toEqual([bobTrash]);
    expect(await where(th.messages[0]!)).toEqual([trash]);
  });

  it("restore of an earlier token cannot bring anything back (no undo entry is made)", async () => {
    const th = await thread(aliceMb, [{ in: [trash] }]);
    const snaps = async () => (await t.t.db.selectFrom("undo_snapshots").select("id").where("user_id", "=", alice.userId).execute()).length;
    const before = await snaps();
    await post(alice, "/threads/actions", { threadIds: [th.id], action: "deleteForever" });
    expect(await snaps()).toBe(before);
  });
});

describe("POST /api/v1/views/trash/empty", () => {
  it("empties one mailbox's Trash only, in batches, and leaves the other mailbox and other users alone", async () => {
    // More than one batch in alice's first mailbox.
    const many = await thread(aliceMb, Array.from({ length: EMPTY_TRASH_BATCH + 3 }, () => ({ in: [trash] })));
    const inInbox = await thread(aliceMb, [{ in: [inbox] }]);
    const other = await thread(alice2Mb, [{ in: [trash2] }]);
    const bobs = await thread(bobMb, [{ in: [bobTrash] }]);
    const res = await post(alice, "/views/trash/empty", { mailboxId: aliceMb });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBeGreaterThanOrEqual(EMPTY_TRASH_BATCH + 3);
    expect(await t.t.db.selectFrom("message_locations").select("uid").where("folder_id", "=", trash).execute()).toEqual([]);
    expect(await exists("messages", many.messages[0]!)).toBe(0);
    expect(await where(inInbox.messages[0]!)).toEqual([inbox]);
    expect(await where(other.messages[0]!)).toEqual([trash2]);
    expect(await where(bobs.messages[0]!)).toEqual([bobTrash]);
    // One queued job per mailbox however many batches (debounced).
    expect(await jobs(aliceMb)).toHaveLength(1);
    expect(await jobs(alice2Mb)).toEqual([]);
  });

  it("without mailboxId empties every Trash of the caller only", async () => {
    const mine = await thread(alice2Mb, [{ in: [trash2] }]);
    const bobs = await thread(bobMb, [{ in: [bobTrash] }]);
    const res = await post(alice, "/views/trash/empty", {});
    expect(res.status).toBe(200);
    expect(await exists("messages", mine.messages[0]!)).toBe(0);
    expect(await where(bobs.messages[0]!)).toEqual([bobTrash]);
    expect(await jobs(bobMb)).toEqual([]);
  });

  it("an empty Trash answers 0; a foreign mailbox is 404 and keeps its mail; unauthenticated is 401", async () => {
    expect((await post(alice, "/views/trash/empty", { mailboxId: aliceMb })).body.removed).toBe(0);
    const bobs = await thread(bobMb, [{ in: [bobTrash] }]);
    expect((await post(alice, "/views/trash/empty", { mailboxId: bobMb })).status).toBe(404);
    expect(await where(bobs.messages[0]!)).toEqual([bobTrash]);
    expect((await post(null, "/views/trash/empty", {})).status).toBe(401);
    expect((await post(alice, "/views/trash/empty", { mailboxId: "nope" })).status).toBe(400);
  });
});
