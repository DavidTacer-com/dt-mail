import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-018g: deleting in Drafts discards the drafts and nothing else; moves taken in Drafts are refused. Synthetic rows
// as the sync stores them (no mail content).

let t: IntApp;
let mb = "";
let me: Principal;
let self = "";
const f: Record<string, string> = {};
let uid = 1;
const day = 86_400_000;
const base = Date.UTC(2026, 10, 1);

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };
async function post(as: Principal | null, path: string, body: unknown): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(as ? asPrincipal(as) : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Body };
}
const act = (body: Record<string, unknown>, as: Principal = me) => post(as, "/threads/actions", body);

const principalOf = async (mailbox: string): Promise<Principal> => ({
  tenantId: DEFAULT_TENANT_ID,
  userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow()).user_id,
});

/** A draft row of the user (the composer's working copy), as POST /drafts stores it. */
async function draftRow(as: Principal, mailbox: string): Promise<string> {
  return (await t.t.db.insertInto("drafts").values({ tenant_id: DEFAULT_TENANT_ID, user_id: as.userId, mailbox_id: mailbox }).returning("id").executeTakeFirstOrThrow()).id;
}

/** A thread of messages, each in the given folders; `draft` marks the location `\Draft`, `draftId` links the app's draft. */
async function thread(mailbox: string, msgs: { at: number; in: string[]; from?: string; draft?: boolean; draftId?: string }[]) {
  const th = await t.t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, last_message_at: new Date(base + Math.max(...msgs.map((m) => m.at)) * day), message_count: msgs.length })
    .returning("id")
    .executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const m of msgs) {
    const row = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, identity_key: `m:${randomUUID()}`, received_at: new Date(base + m.at * day), size: 1, seen: true, draft: m.draft ?? false, draft_id: m.draftId ?? null, thread_id: th.id, from_addrs: JSON.stringify(m.from ? [{ name: null, address: m.from }] : []) })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(row.id);
    for (const folder of m.in) await t.t.db.insertInto("message_locations").values({ folder_id: folder, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: true, draft: m.draft ?? false }).execute();
  }
  return { id: th.id, messages: ids };
}

/** Where a message is: folder paths, `*` for a local placeholder location (a move the worker has not done yet). */
const where = async (messageId: string) =>
  (await t.t.db.selectFrom("message_locations as l").innerJoin("folders as x", "x.id", "l.folder_id").select(["x.path", "l.uid"]).where("l.message_id", "=", messageId).execute())
    .map((r) => `${r.path}${BigInt(r.uid) >= 2n ** 32n ? "*" : ""}`)
    .sort();
const view = async (v: string) => ((await (await fetch(`${t.url}/api/v1/threads?view=${v}&mailboxId=${mb}`, { headers: asPrincipal(me) })).json()) as { items: { id: string; draftCount: number }[] }).items;
const jobs = async (kind: string) => t.t.db.selectFrom("mail_jobs").select(["kind", "payload", "dedupe_key"]).where("mailbox_id", "=", mb).where("kind", "=", kind).where("state", "=", "queued").execute();
const expunges = async () => (await t.t.db.selectFrom("pending_expunges as p").innerJoin("folders as x", "x.id", "p.folder_id").select("x.path").where("p.mailbox_id", "=", mb).execute()).map((r) => r.path).sort();

beforeAll(async () => {
  t = await createIntApp();
  mb = await createTestMailbox(t.t.db);
  me = await principalOf(mb);
  self = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", mb).executeTakeFirstOrThrow()).address;
  for (const [path, role] of [["INBOX", "inbox"], ["Sent", "sent"], ["Drafts", "drafts"], ["Archive", "archive"], ["Trash", "trash"], ["Junk", "junk"]] as const) {
    f[path] = (
      await t.t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }
});
afterAll(async () => {
  await t?.close();
});

describe("POST /api/v1/threads/actions — Drafts (TASK-018g)", () => {
  it("the prod bug: discard from Drafts leaves the Inbox messages where they are and removes the reply draft for good", async () => {
    const draftId = await draftRow(me, mb);
    const th = await thread(mb, [{ at: 1, in: [f.INBOX!] }, { at: 2, in: [f.Sent!], from: self }, { at: 3, in: [f.INBOX!] }, { at: 4, in: [f.Drafts!], from: self, draft: true, draftId }]);
    expect((await view("drafts")).map((x) => x.id)).toContain(th.id);

    const res = await act({ threadIds: [th.id], action: "discardDrafts", view: "drafts" });
    expect(res.status).toBe(200);
    expect(res.body.undo).toBeNull();
    expect(res.body.items).toEqual([expect.objectContaining({ id: th.id, draftCount: 0, messageCount: 3 })]);
    // Received and sent mail untouched (no placeholder location, no pending move); the draft's location is gone.
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX"], ["Sent"], ["INBOX"], []]);
    expect(await t.t.db.selectFrom("pending_moves").select("id").where("mailbox_id", "=", mb).execute()).toEqual([]);
    expect(await t.t.db.selectFrom("messages").select("id").where("id", "=", th.messages[3]!).execute()).toEqual([]);
    // IMAP: the exact copy is expunged by the worker, and the app's draft row goes as DELETE /drafts/:id does it.
    expect(await expunges()).toEqual(["Drafts"]);
    expect(await jobs("writeback.expunge")).toHaveLength(1);
    expect(await jobs("draft.remove")).toEqual([{ kind: "draft.remove", payload: { draftId, mailboxId: mb }, dedupe_key: `draft:${draftId}` }]);
    expect((await t.t.db.selectFrom("drafts").select("deleted_at").where("id", "=", draftId).executeTakeFirstOrThrow()).deleted_at).not.toBeNull();
    const changes = await t.t.db.selectFrom("changes").select(["entity", "entity_id", "op"]).where("user_id", "=", me.userId).where("entity", "=", "draft").execute();
    expect(changes).toEqual([{ entity: "draft", entity_id: draftId, op: "delete" }]);

    // A refetch (LiveSync) does not bring it back to Drafts; the conversation stays in Prejeto.
    expect((await view("drafts")).map((x) => x.id)).not.toContain(th.id);
    expect((await view("inbox")).map((x) => x.id)).toContain(th.id);
  });

  it("discards a draft another client made (no app draft row) and a \\Draft copy outside Drafts; Trash and Junk are not drafts", async () => {
    const th = await thread(mb, [{ at: 5, in: [f.INBOX!] }, { at: 6, in: [f.Drafts!], draft: true }, { at: 7, in: [f.Archive!], draft: true }, { at: 8, in: [f.Trash!], draft: true }]);
    await t.t.db.deleteFrom("pending_expunges").where("mailbox_id", "=", mb).execute();
    const res = await act({ threadIds: [th.id], action: "discardDrafts", view: "drafts" });
    expect(res.status).toBe(200);
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX"], [], [], ["Trash"]]);
    expect(await expunges()).toEqual(["Archive", "Drafts"]);
  });

  it("a thread without drafts: nothing changes", async () => {
    const th = await thread(mb, [{ at: 9, in: [f.INBOX!] }]);
    const res = await act({ threadIds: [th.id], action: "discardDrafts" });
    expect(res.status).toBe(200);
    expect(await where(th.messages[0]!)).toEqual(["INBOX"]);
  });

  it("moves taken in Drafts are refused with 400 and touch nothing; elsewhere trash still works", async () => {
    const th = await thread(mb, [{ at: 10, in: [f.INBOX!] }, { at: 11, in: [f.Drafts!], draft: true }]);
    for (const action of ["trash", "archive", "spam", "moveToInbox", "untrash", "notSpam"]) {
      const res = await act({ threadIds: [th.id], action, view: "drafts" });
      expect(res.status, action).toBe(400);
      expect(res.body.error?.details).toEqual([{ field: "action", issue: "not_in_drafts" }]);
    }
    const moved = await act({ threadIds: [th.id], action: "move", folderId: f.Archive, view: "drafts" });
    expect(moved.status).toBe(400);
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX"], ["Drafts"]]);
    // Flags are fine in Drafts; trash from the Inbox moves the conversation and leaves its draft (Gmail).
    expect((await act({ threadIds: [th.id], action: "markUnread", view: "drafts" })).status).toBe(200);
    expect((await act({ threadIds: [th.id], action: "trash", view: "inbox" })).status).toBe(200);
    expect(await Promise.all(th.messages.map(where))).toEqual([["Trash*"], ["Drafts"]]);
  });

  it("a draft being sent answers 409 and nothing changes", async () => {
    const draftId = await draftRow(me, mb);
    const th = await thread(mb, [{ at: 12, in: [f.INBOX!] }, { at: 13, in: [f.Drafts!], draft: true, draftId }]);
    await t.t.db.insertInto("outbox").values({ tenant_id: DEFAULT_TENANT_ID, user_id: me.userId, mailbox_id: mb, draft_id: draftId, state: "scheduled", send_at: new Date(Date.now() + 60_000), recipients: 1 }).execute();
    const res = await act({ threadIds: [th.id], action: "discardDrafts", view: "drafts" });
    expect(res.status).toBe(409);
    expect(res.body.error?.details).toEqual([{ field: "threadIds", issue: "sending" }]);
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX"], ["Drafts"]]);
    expect((await t.t.db.selectFrom("drafts").select("deleted_at").where("id", "=", draftId).executeTakeFirstOrThrow()).deleted_at).toBeNull();
  });

  it("another user cannot discard the drafts of a thread that is not theirs (404, the draft stays)", async () => {
    const otherMb = await createTestMailbox(t.t.db);
    const other = await principalOf(otherMb);
    const th = await thread(mb, [{ at: 14, in: [f.Drafts!], draft: true }]);
    expect((await act({ threadIds: [th.id], action: "discardDrafts" }, other)).status).toBe(404);
    expect(await where(th.messages[0]!)).toEqual(["Drafts"]);
  });

  it("recovery of the bug's result: untrash brings the trashed Inbox mail back to Inbox and the user's own to Sent", async () => {
    const th = await thread(mb, [{ at: 15, in: [f.Trash!] }, { at: 16, in: [f.Trash!], from: self }, { at: 17, in: [f.Drafts!], draft: true }]);
    expect((await act({ threadIds: [th.id], action: "untrash", view: "trash" })).status).toBe(200);
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX*"], ["Sent*"], ["Drafts"]]);
  });
});
