import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// POST /threads/actions and /messages/actions, flag actions (TASK-013-1). Synthetic rows as the sync stores them.

let t: IntApp;
let alice: Principal;
let bob: Principal;
let aliceMb = "";
let bobMb = "";
let inbox = "";
let sent = "";
let bobInbox = "";
let uid = 1;
const day = 86_400_000;
const base = Date.UTC(2026, 9, 1);

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };
async function post(as: Principal | null, path: string, body: unknown): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(as ? asPrincipal(as) : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Body };
}

const principalOf = async (mb: string): Promise<Principal> => ({
  tenantId: DEFAULT_TENANT_ID,
  userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id,
});

async function folder(mb: string, path: string, role: "inbox" | "sent" | null): Promise<string> {
  return (
    await t.t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 1 })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

/** A thread of messages (each with the given folders, unread unless `seen`). */
async function thread(mb: string, msgs: { at: number; in: string[]; seen?: boolean; flagged?: boolean; from?: string }[]) {
  const th = await t.t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, last_message_at: new Date(base + Math.max(...msgs.map((m) => m.at)) * day), message_count: msgs.length })
    .returning("id")
    .executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const m of msgs) {
    const row = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, identity_key: `m:${randomUUID()}`, received_at: new Date(base + m.at * day), size: 1, seen: m.seen ?? false, flagged: m.flagged ?? false, thread_id: th.id, from_addrs: JSON.stringify(m.from ? [{ name: null, address: m.from }] : []) })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(row.id);
    for (const f of m.in) await t.t.db.insertInto("message_locations").values({ folder_id: f, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: m.seen ?? false, flagged: m.flagged ?? false }).execute();
  }
  return { id: th.id, messages: ids };
}

const flagsOf = async (messageId: string) =>
  (await t.t.db.selectFrom("message_locations").select(["seen", "flagged"]).where("message_id", "=", messageId).execute()).map((r) => `${r.seen ? "S" : "-"}${r.flagged ? "F" : "-"}`);
const pendingOf = async (mb: string) => t.t.db.selectFrom("pending_flag_ops").select(["flag", "value", "previous"]).where("mailbox_id", "=", mb).execute();
const jobsOf = async (mb: string) => t.t.db.selectFrom("mail_jobs").select(["kind", "state"]).where("mailbox_id", "=", mb).execute();

beforeAll(async () => {
  t = await createIntApp();
  aliceMb = await createTestMailbox(t.t.db);
  bobMb = await createTestMailbox(t.t.db);
  alice = await principalOf(aliceMb);
  bob = await principalOf(bobMb);
  inbox = await folder(aliceMb, "INBOX", "inbox");
  sent = await folder(aliceMb, "Sent", "sent");
  bobInbox = await folder(bobMb, "INBOX", "inbox");
});
afterAll(async () => {
  await t?.close();
});

describe("POST /api/v1/threads/actions (flags)", () => {
  it("markRead marks every location of every message read, locally at once, with one write-back job and an undo", async () => {
    const th = await thread(aliceMb, [{ at: 1, in: [inbox] }, { at: 2, in: [inbox, sent] }]);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead" });
    expect(res.status).toBe(200);
    expect((res.body.items as { id: string; unreadCount: number }[]).map((i) => [i.id, i.unreadCount])).toEqual([[th.id, 0]]);
    expect(await flagsOf(th.messages[0]!)).toEqual(["S-"]);
    expect(await flagsOf(th.messages[1]!)).toEqual(["S-", "S-"]);
    expect(await pendingOf(aliceMb)).toHaveLength(3);
    expect((await pendingOf(aliceMb)).every((p) => p.flag === "\\Seen" && p.value && !p.previous)).toBe(true);
    expect(await jobsOf(aliceMb)).toEqual([{ kind: "writeback.flags", state: "queued" }]);
    const undo = res.body.undo as { token: string; expiresAt: string };
    expect(Date.parse(undo.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
    // Change records for the client sync: the messages and the thread.
    const changes = await t.t.db.selectFrom("changes").select(["entity", "entity_id"]).where("user_id", "=", alice.userId).execute();
    expect(changes.map((c) => c.entity_id)).toEqual(expect.arrayContaining([th.id, ...th.messages]));

    // A second action on the same mailbox reuses the queued job (one write-back for both).
    await post(alice, "/threads/actions", { threadIds: [th.id], action: "star" });
    expect(await jobsOf(aliceMb)).toEqual([{ kind: "writeback.flags", state: "queued" }]);

    // Undo puts back exactly the previous state, once.
    const back = await post(alice, "/threads/actions", { action: "restore", undoToken: undo.token });
    expect(back.status).toBe(200);
    expect(back.body.undo).toBeNull();
    expect(await flagsOf(th.messages[0]!)).toEqual(["--"]);
    // Only what the undone action changed: \Seen back to unread; the later star (latest message, both folders) stays.
    expect(await flagsOf(th.messages[1]!)).toEqual(["-F", "-F"]);
    expect((await post(alice, "/threads/actions", { action: "restore", undoToken: undo.token })).status).toBe(404);
  });

  it("markRead with messageIds reads only those messages: mail that arrived after the conversation was opened stays unread (TASK-058)", async () => {
    const th = await thread(aliceMb, [{ at: 1, in: [inbox] }, { at: 2, in: [inbox, sent] }, { at: 3, in: [inbox] }]);
    // The reader saw the first two; the third came with a later sync.
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead", messageIds: [th.messages[0], th.messages[1]] });
    expect(res.status).toBe(200);
    expect((res.body.items as { id: string; unreadCount: number }[]).map((i) => [i.id, i.unreadCount])).toEqual([[th.id, 1]]);
    expect(await flagsOf(th.messages[0]!)).toEqual(["S-"]);
    expect(await flagsOf(th.messages[1]!)).toEqual(["S-", "S-"]);
    expect(await flagsOf(th.messages[2]!)).toEqual(["--"]);
    // Only the read messages' locations go to the server.
    const pending = await t.t.db.selectFrom("pending_flag_ops").select("message_id").where("message_id", "in", th.messages).execute();
    expect(pending.map((p) => p.message_id).sort()).toEqual([th.messages[0], th.messages[1], th.messages[1]].sort());
    // An id that is not in the thread changes nothing elsewhere and is not an error (it may have been re-threaded).
    const other = await thread(aliceMb, [{ at: 4, in: [inbox] }]);
    const res2 = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead", messageIds: [other.messages[0]] });
    expect(res2.status).toBe(200);
    expect(await flagsOf(other.messages[0]!)).toEqual(["--"]);
    expect(await flagsOf(th.messages[2]!)).toEqual(["--"]);
  });

  it("messageIds is only taken with markRead; malformed lists are refused (TASK-058)", async () => {
    const th = await thread(aliceMb, [{ at: 1, in: [inbox] }]);
    for (const action of ["markUnread", "star", "archive", "trash"]) {
      const res = await post(alice, "/threads/actions", { threadIds: [th.id], action, messageIds: [th.messages[0]] });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "validation_failed", details: [{ field: "messageIds", issue: "only_mark_read" }] });
    }
    for (const messageIds of [[], ["not-a-uuid"], [th.messages[0], th.messages[0]]]) {
      const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead", messageIds });
      expect(res.status).toBe(400);
    }
    expect(await flagsOf(th.messages[0]!)).toEqual(["--"]);
  });

  it("markRead with messageIds of another user's thread is 404 and changes nothing (TASK-058)", async () => {
    const th = await thread(aliceMb, [{ at: 1, in: [inbox] }]);
    const res = await post(bob, "/threads/actions", { threadIds: [th.id], action: "markRead", messageIds: [th.messages[0]] });
    expect(res.status).toBe(404);
    expect(await flagsOf(th.messages[0]!)).toEqual(["--"]);
  });

  it("markUnread and star act on the latest message, unstar on all (Gmail)", async () => {
    const th = await thread(aliceMb, [{ at: 1, in: [inbox], seen: true, flagged: true }, { at: 3, in: [inbox], seen: true }]);
    await post(alice, "/threads/actions", { threadIds: [th.id], action: "markUnread" });
    expect([await flagsOf(th.messages[0]!), await flagsOf(th.messages[1]!)]).toEqual([["SF"], ["--"]]);
    await post(alice, "/threads/actions", { threadIds: [th.id], action: "star" });
    expect(await flagsOf(th.messages[1]!)).toEqual(["-F"]);
    await post(alice, "/threads/actions", { threadIds: [th.id], action: "unstar" });
    expect([await flagsOf(th.messages[0]!), await flagsOf(th.messages[1]!)]).toEqual([["S-"], ["--"]]);
    // A flag changed twice before the write-back keeps its first `previous` (the server's value).
    const p = await t.t.db.selectFrom("pending_flag_ops").select(["value", "previous"]).where("message_id", "=", th.messages[1]!).where("flag", "=", "\\Flagged").executeTakeFirstOrThrow();
    expect(p).toEqual({ value: false, previous: false });
  });

  it("nothing to change: 200, no pending row, no job, no undo", async () => {
    const mb = await createTestMailbox(t.t.db);
    const who = await principalOf(mb);
    const f = await folder(mb, "INBOX", "inbox");
    const th = await thread(mb, [{ at: 1, in: [f], seen: true }]);
    const res = await post(who, "/threads/actions", { threadIds: [th.id], action: "markRead" });
    expect(res.status).toBe(200);
    expect(res.body.undo).toBeNull();
    expect(await pendingOf(mb)).toEqual([]);
    expect(await jobsOf(mb)).toEqual([]);
  });

  it("another user's thread (alone or with own ones) is 404 for the whole request and changes nothing", async () => {
    const mine = await thread(aliceMb, [{ at: 5, in: [inbox] }]);
    const theirs = await thread(bobMb, [{ at: 5, in: [bobInbox] }]);
    for (const ids of [[theirs.id], [mine.id, theirs.id], [randomUUID()]]) {
      const res = await post(alice, "/threads/actions", { threadIds: ids, action: "markRead" });
      expect(res.status, JSON.stringify(ids)).toBe(404);
    }
    expect(await flagsOf(mine.messages[0]!)).toEqual(["--"]);
    expect(await flagsOf(theirs.messages[0]!)).toEqual(["--"]);
    expect(await pendingOf(bobMb)).toEqual([]);
    // Bob cannot use Alice's undo token either.
    const done = await post(alice, "/threads/actions", { threadIds: [mine.id], action: "markRead" });
    const token = (done.body.undo as { token: string }).token;
    expect((await post(bob, "/threads/actions", { action: "restore", undoToken: token })).status).toBe(404);
    expect(await flagsOf(mine.messages[0]!)).toEqual(["S-"]);
  });

  it("validation: ids 1..500 unique lower-case UUIDs, a known action, an undo token for restore; a move needs its folder", async () => {
    const th = await thread(aliceMb, [{ at: 6, in: [inbox] }]);
    const bad: [unknown, string][] = [
      [{ threadIds: [], action: "markRead" }, "threadIds"],
      [{ threadIds: Array.from({ length: 501 }, () => randomUUID()), action: "markRead" }, "threadIds"],
      [{ threadIds: [th.id, th.id], action: "markRead" }, "threadIds"],
      [{ threadIds: [th.id.toUpperCase()], action: "markRead" }, "threadIds"],
      [{ threadIds: [th.id], action: "explode" }, "action"],
      [{ action: "restore" }, "undoToken"],
      [{ threadIds: [th.id], action: "markRead", extra: 1 }, "extra"],
    ];
    for (const [body, field] of bad) {
      const res = await post(alice, "/threads/actions", body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.body.error?.details?.[0]?.field).toBe(field);
    }
    expect((await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead" })).status).toBe(200);
    // A mailbox whose "Archive" cannot take the role (not selectable) and that has no other: 409, nothing changes.
    const odd = await createTestMailbox(t.t.db);
    const oddInbox = await folder(odd, "INBOX", "inbox");
    await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: odd, path: "Archive", name: "Archive", selectable: false }).execute();
    const oddTh = await thread(odd, [{ at: 6, in: [oddInbox] }]);
    const move = await post(await principalOf(odd), "/threads/actions", { threadIds: [oddTh.id], action: "archive" });
    expect(move.status).toBe(409);
    expect(move.body.error).toMatchObject({ code: "conflict", details: [{ field: "action", issue: "no_archive_folder" }] });
    expect(await t.t.db.selectFrom("message_locations").select("folder_id").where("message_id", "=", oddTh.messages[0]!).execute()).toEqual([{ folder_id: oddInbox }]);
    expect((await post(alice, "/threads/actions", { threadIds: [th.id], action: "move" })).body.error?.details?.[0]).toEqual({ field: "folderId", issue: "required" });
    // 500 ids is fine (validation-wise; unknown ids → 404).
    expect((await post(alice, "/threads/actions", { threadIds: Array.from({ length: 500 }, () => randomUUID()), action: "markRead" })).status).toBe(404);
  });

  it("an expired undo token is 404", async () => {
    const th = await thread(aliceMb, [{ at: 7, in: [inbox] }]);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead" });
    const token = (res.body.undo as { token: string }).token;
    await t.t.db.updateTable("undo_snapshots").set({ expires_at: new Date(Date.now() - 1000) }).where("id", "=", token).execute();
    expect((await post(alice, "/threads/actions", { action: "restore", undoToken: token })).status).toBe(404);
    expect(await flagsOf(th.messages[0]!)).toEqual(["S-"]);
  });

  it("undo skips a folder whose UIDVALIDITY changed and entries of folders that are not the caller's", async () => {
    const work = await folder(aliceMb, "Work", null);
    const th = await thread(aliceMb, [{ at: 10, in: [work] }]);
    const res = await post(alice, "/threads/actions", { threadIds: [th.id], action: "markRead" });
    const token = (res.body.undo as { token: string }).token;
    const entries = (await t.t.db.selectFrom("undo_snapshots").select("entries").where("id", "=", token).executeTakeFirstOrThrow()).entries;
    expect(entries.map((e) => (e as { uidvalidity?: string }).uidvalidity)).toEqual(["1"]);
    // The folder was reset: the same UID now names another message, which the undo must not touch.
    await t.t.db.updateTable("folders").set({ uidvalidity: 2 }).where("id", "=", work).execute();
    const back = await post(alice, "/threads/actions", { action: "restore", undoToken: token });
    expect(back.status).toBe(200);
    expect(await flagsOf(th.messages[0]!)).toEqual(["S-"]);

    // A snapshot naming another user's location (cannot come from the API; defence in depth) changes nothing there.
    const theirs = await thread(bobMb, [{ at: 10, in: [bobInbox], seen: true }]);
    const loc = await t.t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("message_id", "=", theirs.messages[0]!).executeTakeFirstOrThrow();
    const forged = await t.t.db
      .insertInto("undo_snapshots")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: alice.userId, entries: JSON.stringify([{ folderId: loc.folder_id, uidvalidity: "1", uid: String(loc.uid), flag: "\\Seen", value: false }]) })
      .returning("id")
      .executeTakeFirstOrThrow();
    expect((await post(alice, "/threads/actions", { action: "restore", undoToken: forged.id })).status).toBe(200);
    expect(await flagsOf(theirs.messages[0]!)).toEqual(["S-"]);
  });
});

describe("POST /api/v1/messages/actions", () => {
  it("star one message, MessageMeta back, undo; another user's message 404; 401 without a principal", async () => {
    const th = await thread(aliceMb, [{ at: 8, in: [inbox] }, { at: 9, in: [inbox] }]);
    const res = await post(alice, "/messages/actions", { messageIds: [th.messages[0]], action: "star" });
    expect(res.status).toBe(200);
    expect((res.body.items as { id: string; flagged: boolean }[]).map((m) => [m.id, m.flagged])).toEqual([[th.messages[0], true]]);
    expect(await flagsOf(th.messages[1]!)).toEqual(["--"]);
    const back = await post(alice, "/messages/actions", { action: "restore", undoToken: (res.body.undo as { token: string }).token });
    expect((back.body.items as { flagged: boolean }[]).map((m) => m.flagged)).toEqual([false]);
    const theirs = await thread(bobMb, [{ at: 9, in: [bobInbox] }]);
    expect((await post(alice, "/messages/actions", { messageIds: [theirs.messages[0]], action: "markRead" })).status).toBe(404);
    expect((await post(null, "/messages/actions", { messageIds: [th.messages[0]], action: "markRead" })).status).toBe(401);
    expect((await post(null, "/threads/actions", { threadIds: [th.id], action: "markRead" })).status).toBe(401);
  });
});

describe("POST /api/v1/threads/actions — moves (TASK-013-2)", () => {
  let mb = "";
  let me: Principal;
  let self = "";
  const f: Record<string, string> = {};
  beforeAll(async () => {
    mb = await createTestMailbox(t.t.db);
    me = await principalOf(mb);
    self = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", mb).executeTakeFirstOrThrow()).address;
    for (const [path, role] of [["INBOX", "inbox"], ["Sent", "sent"], ["Drafts", "drafts"], ["Archive", "archive"], ["Trash", "trash"], ["Junk", "junk"], ["Work", null]] as const) f[path] = await folder(mb, path, role as never);
  });
  const where = async (messageId: string) =>
    (
      await t.t.db.selectFrom("message_locations as l").innerJoin("folders as x", "x.id", "l.folder_id").select(["x.path", "l.uid"]).where("l.message_id", "=", messageId).execute()
    )
      .map((r) => `${r.path}${BigInt(r.uid) >= 2n ** 32n ? "*" : ""}`)
      .sort();
  const act = (body: Record<string, unknown>) => post(me, "/threads/actions", body);

  it("archive moves only the Inbox copies, locally at once, with one move job, change records and an undo that cancels it", async () => {
    const th = await thread(mb, [{ at: 1, in: [f.INBOX!] }, { at: 2, in: [f.Sent!], from: self }]);
    const res = await act({ threadIds: [th.id], action: "archive" });
    expect(res.status).toBe(200);
    expect((res.body.items as { id: string }[]).map((i) => i.id)).toEqual([th.id]);
    expect(await where(th.messages[0]!)).toEqual(["Archive*"]);
    expect(await where(th.messages[1]!)).toEqual(["Sent"]);
    expect(await jobsOf(mb)).toEqual([{ kind: "writeback.moves", state: "queued" }]);
    const rows = await t.t.db.selectFrom("pending_moves").select(["from_folder_id", "to_folder_id"]).where("mailbox_id", "=", mb).execute();
    expect(rows).toEqual([{ from_folder_id: f.INBOX, to_folder_id: f.Archive }]);
    const changes = await t.t.db.selectFrom("changes").select("entity_id").where("user_id", "=", me.userId).execute();
    expect(changes.map((c) => c.entity_id)).toEqual(expect.arrayContaining([th.id, th.messages[0]]));
    // The thread is in the Archive view now, not in Inbox.
    const view = async (v: string) => ((await (await fetch(`${t.url}/api/v1/threads?view=${v}&mailboxId=${mb}`, { headers: asPrincipal(me) })).json()) as { items: { id: string }[] }).items.map((i) => i.id);
    expect(await view("archive")).toContain(th.id);
    expect(await view("inbox")).not.toContain(th.id);

    // Undo before the write-back: back in Inbox; the pending move now ends where it started (the worker cancels it).
    const back = await act({ action: "restore", undoToken: (res.body.undo as { token: string }).token });
    expect(back.status).toBe(200);
    expect(await where(th.messages[0]!)).toEqual(["INBOX*"]);
    expect(await t.t.db.selectFrom("pending_moves").select(["from_folder_id", "to_folder_id"]).where("mailbox_id", "=", mb).execute()).toEqual([{ from_folder_id: f.INBOX, to_folder_id: f.INBOX }]);
    expect(await view("inbox")).toContain(th.id);
  });

  it("review round 1: undo of archive moves back only the copy it moved, not one that was already in Archive", async () => {
    const th = await thread(mb, [{ at: 2.5, in: [f.INBOX!, f.Archive!] }]);
    const res = await act({ threadIds: [th.id], action: "archive" });
    expect(await where(th.messages[0]!)).toEqual(["Archive", "Archive*"]);
    await act({ action: "restore", undoToken: (res.body.undo as { token: string }).token });
    expect(await where(th.messages[0]!)).toEqual(["Archive", "INBOX*"]);
  });

  it("trash takes everything but Drafts; untrash brings received mail to Inbox and the user's own to Sent", async () => {
    const th = await thread(mb, [{ at: 3, in: [f.INBOX!] }, { at: 4, in: [f.Sent!], from: self }, { at: 5, in: [f.Drafts!], from: self }, { at: 6, in: [f.Archive!] }]);
    await act({ threadIds: [th.id], action: "trash" });
    expect(await Promise.all(th.messages.map(where))).toEqual([["Trash*"], ["Trash*"], ["Drafts"], ["Trash*"]]);
    await act({ threadIds: [th.id], action: "untrash" });
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX*"], ["Sent*"], ["Drafts"], ["INBOX*"]]);
  });

  it("spam / notSpam, moveToInbox from Archive and ordinary folders, move to a folder (Sent and Drafts stay)", async () => {
    const th = await thread(mb, [{ at: 7, in: [f.INBOX!] }, { at: 8, in: [f.Work!] }, { at: 9, in: [f.Sent!], from: self }]);
    await act({ threadIds: [th.id], action: "spam" });
    expect(await Promise.all(th.messages.map(where))).toEqual([["Junk*"], ["Junk*"], ["Sent"]]);
    await act({ threadIds: [th.id], action: "notSpam" });
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX*"], ["INBOX*"], ["Sent"]]);
    const res = await act({ threadIds: [th.id], action: "move", folderId: f.Work });
    expect(await Promise.all(th.messages.map(where))).toEqual([["Work*"], ["Work*"], ["Sent"]]);
    await act({ threadIds: [th.id], action: "moveToInbox" });
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX*"], ["INBOX*"], ["Sent"]]);
    // Undo of the move to Work after later moves: nothing is in Work any more, so nothing changes (no surprise jumps).
    expect((await act({ action: "restore", undoToken: (res.body.undo as { token: string }).token })).status).toBe(200);
    expect(await Promise.all(th.messages.map(where))).toEqual([["INBOX*"], ["INBOX*"], ["Sent"]]);
  });

  it("move: unknown folder, another user's folder and threads of another mailbox are 400; nothing to move → no job, no undo", async () => {
    const th = await thread(mb, [{ at: 10, in: [f.Archive!] }]);
    expect((await act({ threadIds: [th.id], action: "move", folderId: randomUUID() })).body.error?.details?.[0]).toEqual({ field: "folderId", issue: "unknown" });
    expect((await act({ threadIds: [th.id], action: "move", folderId: bobInbox })).body.error?.details?.[0]).toEqual({ field: "folderId", issue: "unknown" });
    // Unified request: the target folder belongs to one mailbox only.
    const second = await createTestMailbox(t.t.db, { userId: me.userId });
    const secondInbox = await folder(second, "INBOX", "inbox");
    const other = await thread(second, [{ at: 10, in: [secondInbox] }]);
    expect((await act({ threadIds: [th.id, other.id], action: "move", folderId: f.Work })).body.error?.details?.[0]).toEqual({ field: "folderId", issue: "other_mailbox" });
    // A role one of the mailboxes cannot have (its name taken by a folder that cannot hold it, ADR-044): 409 for the
    // whole request, the other mailbox's thread does not move either.
    await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: second, path: "Trash", name: "Trash", selectable: false }).execute();
    expect((await act({ threadIds: [th.id, other.id], action: "trash" })).body.error?.details?.[0]).toEqual({ field: "action", issue: "no_trash_folder" });
    expect(await where(th.messages[0]!)).toEqual(["Archive"]);
    const jobsBefore = (await jobsOf(mb)).length;
    const res = await act({ threadIds: [th.id], action: "archive" });
    expect(res.status).toBe(200);
    expect(res.body.undo).toBeNull();
    expect((await jobsOf(mb)).length).toBe(jobsBefore);
    expect(await where(th.messages[0]!)).toEqual(["Archive"]);
    // Another user's thread: 404, nothing changes.
    const theirs = await thread(bobMb, [{ at: 10, in: [bobInbox] }]);
    expect((await act({ threadIds: [th.id, theirs.id], action: "trash" })).status).toBe(404);
    expect(await where(th.messages[0]!)).toEqual(["Archive"]);
  });
});

describe("a Trash, Archive or Junk the mailbox does not have is created on first use (ADR-044)", () => {
  const roleRows = (mb: string) =>
    t.t.db.selectFrom("folders").select(["id", "path", "special_use", "server_create"]).where("mailbox_id", "=", mb).where("special_use", "in", ["trash", "archive", "junk"]).orderBy("path").execute();

  it("trash, archive and spam: the folder row at once (pending), the move local, one write-back job, the folder in GET /folders", async () => {
    const mb = await createTestMailbox(t.t.db);
    const box = await principalOf(mb);
    const mbInbox = await folder(mb, "INBOX", "inbox");
    const [a, b, c] = [await thread(mb, [{ at: 1, in: [mbInbox] }]), await thread(mb, [{ at: 2, in: [mbInbox] }]), await thread(mb, [{ at: 3, in: [mbInbox] }])];
    for (const [th, action] of [[a, "trash"], [b, "archive"], [c, "spam"]] as const) {
      const res = await post(box, "/threads/actions", { threadIds: [th.id], action });
      expect(res.status, action).toBe(200);
      expect(res.body.undo).not.toBeNull();
    }
    const rows = await roleRows(mb);
    expect(rows.map((r) => [r.path, r.special_use, r.server_create])).toEqual([
      ["Archive", "archive", "pending"],
      ["Junk", "junk", "pending"],
      ["Trash", "trash", "pending"],
    ]);
    const where = async (messageId: string) => (await t.t.db.selectFrom("message_locations").select("folder_id").where("message_id", "=", messageId).execute()).map((l) => l.folder_id);
    const id = (role: string) => rows.find((r) => r.special_use === role)!.id;
    expect(await where(a.messages[0]!)).toEqual([id("trash")]);
    expect(await where(b.messages[0]!)).toEqual([id("archive")]);
    expect(await where(c.messages[0]!)).toEqual([id("junk")]);
    expect(await jobsOf(mb)).toEqual([{ kind: "writeback.moves", state: "queued" }]);
    const listed = await fetch(`${t.url}/api/v1/folders?mailboxId=${mb}`, { headers: asPrincipal(box) });
    expect(((await listed.json()) as { items: { specialUse: string | null }[] }).items.map((f) => f.specialUse).sort()).toEqual(["archive", "inbox", "junk", "trash"]);
    // The clients learn about the new folders from the change feed.
    const labels = await t.t.db.selectFrom("changes").select("entity_id").where("user_id", "=", box.userId).where("entity", "=", "label").execute();
    expect(labels.map((l) => l.entity_id).sort()).toEqual(rows.map((r) => r.id).sort());
    // A second Delete reuses the row.
    const d = await thread(mb, [{ at: 4, in: [mbInbox] }]);
    expect((await post(box, "/threads/actions", { threadIds: [d.id], action: "trash" })).status).toBe(200);
    expect((await roleRows(mb)).length).toBe(3);
  });

  it("concurrent actions make one row", async () => {
    const mb = await createTestMailbox(t.t.db);
    const box = await principalOf(mb);
    const mbInbox = await folder(mb, "INBOX", "inbox");
    const ths = [];
    for (let i = 0; i < 6; i++) ths.push(await thread(mb, [{ at: 10 + i, in: [mbInbox] }]));
    const answers = await Promise.all(ths.map((th) => post(box, "/threads/actions", { threadIds: [th.id], action: "trash" })));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await roleRows(mb)).map((r) => r.path)).toEqual(["Trash"]);
  });

  it("refused by the server less than 10 minutes ago: 409 trash_folder_not_created, nothing changes; later the next action tries again", async () => {
    const mb = await createTestMailbox(t.t.db);
    const box = await principalOf(mb);
    const mbInbox = await folder(mb, "INBOX", "inbox");
    const trash = (
      await t.t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path: "Trash", name: "Trash", special_use: "trash", special_use_source: "name", server_create: "refused", server_create_at: new Date(Date.now() - 60_000) })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const th = await thread(mb, [{ at: 20, in: [mbInbox] }]);
    const res = await post(box, "/threads/actions", { threadIds: [th.id], action: "trash" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "conflict", details: [{ field: "action", issue: "trash_folder_not_created" }] });
    expect(await jobsOf(mb)).toEqual([]);
    // Not shown while refused.
    const listed = await fetch(`${t.url}/api/v1/folders?mailboxId=${mb}`, { headers: asPrincipal(box) });
    expect(((await listed.json()) as { items: { specialUse: string | null }[] }).items.map((f) => f.specialUse)).toEqual(["inbox"]);
    // 10 minutes later (also after folder discovery took its role away): pending again, the move proceeds.
    await t.t.db.updateTable("folders").set({ server_create_at: new Date(Date.now() - 11 * 60_000), special_use: null, special_use_source: null, missing_since: new Date() }).where("id", "=", trash).execute();
    expect((await post(box, "/threads/actions", { threadIds: [th.id], action: "trash" })).status).toBe(200);
    expect((await roleRows(mb)).map((r) => [r.id, r.server_create])).toEqual([[trash, "pending"]]);
  });

  it("an existing role-less folder of that name takes the role (no new row)", async () => {
    const mb = await createTestMailbox(t.t.db);
    const box = await principalOf(mb);
    const mbInbox = await folder(mb, "INBOX", "inbox");
    const junk = await folder(mb, "Junk", null);
    const th = await thread(mb, [{ at: 30, in: [mbInbox] }]);
    expect((await post(box, "/threads/actions", { threadIds: [th.id], action: "spam" })).status).toBe(200);
    expect((await roleRows(mb)).map((r) => [r.id, r.special_use, r.server_create])).toEqual([[junk, "junk", null]]);
  });

  it("untrash and moveToInbox need only the Inbox: unchanged", async () => {
    const mb = await createTestMailbox(t.t.db);
    const box = await principalOf(mb);
    const mbInbox = await folder(mb, "INBOX", "inbox");
    const th = await thread(mb, [{ at: 40, in: [mbInbox] }]);
    expect((await post(box, "/threads/actions", { threadIds: [th.id], action: "moveToInbox" })).status).toBe(200);
    expect((await post(box, "/threads/actions", { threadIds: [th.id], action: "untrash" })).status).toBe(200);
    expect(await roleRows(mb)).toEqual([]);
    // Archive of a thread that is not in the Inbox moves nothing: no Archive row is left behind.
    const sentOnly = await thread(mb, [{ at: 41, in: [await folder(mb, "Sent", "sent")] }]);
    const res = await post(box, "/threads/actions", { threadIds: [sentOnly.id], action: "archive" });
    expect(res.status).toBe(200);
    expect(res.body.undo).toBeNull();
    expect(await roleRows(mb)).toEqual([]);
  });
});
