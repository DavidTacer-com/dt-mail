import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-018h: every thread action × every view the web sends it from, on threads that live in several folders at once.
// Each cell asserts where every message is afterwards: exactly the locations the action is meant for move, nothing else.
// Synthetic rows as the sync stores them (no mail content).

let t: IntApp;
let me: Principal;
const PEER = "peer@example.test";
let uid = 1;
const day = 86_400_000;
const base = Date.UTC(2026, 11, 1);
const ROLES = [["INBOX", "inbox"], ["Sent", "sent"], ["Drafts", "drafts"], ["Archive", "archive"], ["Trash", "trash"], ["Junk", "junk"], ["Work", null]] as const;
const folders = new Map<string, Record<string, string>>(); // mailbox → path → folder id
const selfOf = new Map<string, string>();

async function mailbox(address: string, userId?: string): Promise<string> {
  const mb = await createTestMailbox(t.t.db, { address, ...(userId ? { userId } : {}) });
  const f: Record<string, string> = {};
  for (const [path, role] of ROLES)
    f[path] = (
      await t.t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 1 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  folders.set(mb, f);
  selfOf.set(mb, address);
  return mb;
}

/**
 * The fixture shapes. A: received in Inbox, the user's reply in Sent, a reply draft in Drafts. B: received in Inbox, an
 * earlier received message already in Trash. C: received mail in Junk, the user's reply in Sent.
 */
const SHAPES = {
  A: [{ in: "INBOX" }, { in: "Sent", self: true }, { in: "Drafts", self: true, draft: true }],
  B: [{ in: "INBOX" }, { in: "Trash" }],
  C: [{ in: "Junk" }, { in: "Sent", self: true }],
} as const;
type Shape = keyof typeof SHAPES;

async function thread(mb: string, shape: Shape) {
  const th = await t.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, last_message_at: new Date(base), message_count: SHAPES[shape].length }).returning("id").executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const [i, m] of SHAPES[shape].entries()) {
    const draft = "draft" in m && m.draft;
    const row = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, identity_key: `m:${randomUUID()}`, received_at: new Date(base + i * day), size: 1, seen: true, draft, thread_id: th.id, from_addrs: JSON.stringify([{ name: null, address: "self" in m ? selfOf.get(mb) : PEER }]) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: folders.get(mb)![m.in]!, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: true, draft }).execute();
    ids.push(row.id);
  }
  return { id: th.id, messages: ids };
}

/** Each message's folders, `*` for a location the worker has not written yet (a local move). */
const where = async (messageId: string) =>
  (await t.t.db.selectFrom("message_locations as l").innerJoin("folders as x", "x.id", "l.folder_id").select(["x.path", "l.uid"]).where("l.message_id", "=", messageId).execute())
    .map((r) => `${r.path}${BigInt(r.uid) >= 2n ** 32n ? "*" : ""}`)
    .sort()
    .join("+");

type Action = "trash" | "archive" | "spam" | "move" | "untrash" | "notSpam" | "discardDrafts";
const ACTIONS: Action[] = ["trash", "archive", "spam", "move", "untrash", "notSpam", "discardDrafts"];

/** Where the messages of each shape end up (one string per message, "" = gone). The intent of each action. */
const EXPECTED: Record<Action, Record<Shape, string[]>> = {
  // Gmail: deleting a conversation takes the user's replies too; drafts belong to the composer; Trash stays Trash.
  trash: { A: ["Trash*", "Trash*", "Drafts"], B: ["Trash*", "Trash"], C: ["Trash*", "Trash*"] },
  archive: { A: ["Archive*", "Sent", "Drafts"], B: ["Archive*", "Trash"], C: ["Junk", "Sent"] },
  spam: { A: ["Junk*", "Sent", "Drafts"], B: ["Junk*", "Trash"], C: ["Junk", "Sent"] },
  // To a folder: what is in Sent, Drafts, Trash and Junk stays (deleted mail is not taken out of Trash by a move).
  move: { A: ["Work*", "Sent", "Drafts"], B: ["Work*", "Trash"], C: ["Junk", "Sent"] },
  untrash: { A: ["INBOX", "Sent", "Drafts"], B: ["INBOX", "INBOX*"], C: ["Junk", "Sent"] },
  notSpam: { A: ["INBOX", "Sent", "Drafts"], B: ["INBOX", "Trash"], C: ["INBOX*", "Sent"] },
  discardDrafts: { A: ["INBOX", "Sent", ""], B: ["INBOX", "Trash"], C: ["Junk", "Sent"] },
};
const UNCHANGED: Record<Shape, string[]> = { A: ["INBOX", "Sent", "Drafts"], B: ["INBOX", "Trash"], C: ["Junk", "Sent"] };

/**
 * The views of the web and what reaches the api: the list's view as `view` (Unread is the Inbox's; a domain group and
 * All inboxes are scopes of a view and send it), and the assistant's proposals, which send none (`view: undefined`).
 * `mailboxes`: one, or two of the user's (a domain group: same domain; All inboxes: different domains).
 */
const VIEWS = [
  { name: "inbox", view: "inbox", mailboxes: 1 },
  { name: "drafts", view: "drafts", mailboxes: 1 },
  { name: "sent", view: "sent", mailboxes: 1 },
  { name: "trash", view: "trash", mailboxes: 1 },
  { name: "junk", view: "junk", mailboxes: 1 },
  { name: "starred", view: "starred", mailboxes: 1 },
  { name: "unread", view: "inbox", mailboxes: 1 },
  { name: "domain group", view: "inbox", mailboxes: 2, sameDomain: true },
  { name: "All inboxes", view: "inbox", mailboxes: 2, sameDomain: false },
  { name: "assistant (no view)", view: undefined, mailboxes: 1 },
] as const;

const MOVES = new Set<Action>(["trash", "archive", "spam", "move", "untrash", "notSpam"]);

let single = "";
let pair: Record<"same" | "other", [string, string]>;

beforeAll(async () => {
  t = await createIntApp();
  const run = randomUUID().slice(0, 8);
  single = await mailbox(`me-${run}@matrix.test`);
  me = { tenantId: DEFAULT_TENANT_ID, userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", single).executeTakeFirstOrThrow()).user_id };
  pair = {
    same: [await mailbox(`a-${run}@group.test`, me.userId), await mailbox(`b-${run}@group.test`, me.userId)],
    other: [await mailbox(`c-${run}@one.test`, me.userId), await mailbox(`d-${run}@two.test`, me.userId)],
  };
});
afterAll(async () => {
  await t?.close();
});

describe("thread actions × views (TASK-018h)", () => {
  for (const v of VIEWS)
    for (const action of ACTIONS)
      it(`${action} from ${v.name}`, async () => {
        const boxes = v.mailboxes === 1 ? [single] : v.sameDomain ? pair.same : pair.other;
        // All shapes in one request; with two mailboxes A and C live in the first, B in the second.
        const a = await thread(boxes[0]!, "A");
        const b = await thread(boxes.at(-1)!, "B");
        const c = await thread(boxes[0]!, "C");
        const body = { threadIds: [a.id, b.id, c.id], action, ...(v.view ? { view: v.view } : {}), ...(action === "move" ? { folderId: folders.get(boxes[0]!)!.Work } : {}) };
        const res = await fetch(`${t.url}/api/v1/threads/actions`, { method: "POST", headers: { "Content-Type": "application/json", ...asPrincipal(me) }, body: JSON.stringify(body) });
        const json = (await res.json()) as { error?: { details?: { field: string; issue: string }[] } };

        let want: Record<Shape, string[]>;
        if (v.view === "drafts" && MOVES.has(action)) {
          // Nothing moves out of Drafts by a thread move (the prod bug): refused, nothing changes.
          expect(res.status).toBe(400);
          expect(json.error?.details).toEqual([{ field: "action", issue: "not_in_drafts" }]);
          want = UNCHANGED;
        } else if (action === "move" && boxes.length === 2) {
          // A folder belongs to one mailbox: threads of two are refused, nothing changes.
          expect(res.status).toBe(400);
          expect(json.error?.details).toEqual([{ field: "folderId", issue: "other_mailbox" }]);
          want = UNCHANGED;
        } else {
          expect(res.status).toBe(200);
          want = EXPECTED[action];
        }
        expect({ A: await Promise.all(a.messages.map(where)), B: await Promise.all(b.messages.map(where)), C: await Promise.all(c.messages.map(where)) }).toEqual(want);
      });
});

// TASK-045: read/unread on a whole view (`POST /threads/actions/all`) × every view and scope of the web. Each cell builds
// the same mail twice, for two fresh users: one marks the whole view, the other lists the view (every page) and sends
// those ids to `POST /threads/actions`. Every message's read state must end the same — the scope selects exactly what
// the list shows, and the Gmail rules (read: all messages, unread: the latest) are the same — and the expected threads
// must have changed.

const seenOf = async (messageId: string) =>
  (await t.t.db.selectFrom("message_locations").select("seen").where("message_id", "=", messageId).orderBy("folder_id").execute()).map((r) => (r.seen ? "r" : "u")).join("");

async function world(run: string, twoMailboxes: boolean, sameDomain: boolean, seen: boolean) {
  const first = await mailbox(`w-${run}@one.test`);
  const p: Principal = { tenantId: DEFAULT_TENANT_ID, userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", first).executeTakeFirstOrThrow()).user_id };
  const boxes = twoMailboxes ? [first, await mailbox(`x-${run}@${sameDomain ? "one" : "two"}.test`, p.userId)] : [first];
  const shapes = { A: await thread(boxes[0]!, "A"), B: await thread(boxes.at(-1)!, "B"), C: await thread(boxes[0]!, "C") };
  if (!seen) {
    const ids = Object.values(shapes).flatMap((s) => s.messages);
    await t.t.db.updateTable("message_locations").set({ seen: false }).where("message_id", "in", ids).execute();
    await t.t.db.updateTable("messages").set({ seen: false }).where("id", "in", ids).execute();
    for (const s of Object.values(shapes)) await t.t.db.updateTable("threads").set({ unread_count: SHAPES_LEN(s) }).where("id", "=", s.id).execute();
  }
  return { p, boxes, shapes };
}
const SHAPES_LEN = (s: { messages: string[] }) => s.messages.length;

const BULK_VIEWS = [
  { name: "inbox", q: { view: "inbox" }, mailboxes: 1 },
  { name: "unread", q: { view: "inbox", unread: true }, mailboxes: 1 },
  { name: "sent", q: { view: "sent" }, mailboxes: 1 },
  { name: "drafts", q: { view: "drafts" }, mailboxes: 1 },
  { name: "trash", q: { view: "trash" }, mailboxes: 1 },
  { name: "junk", q: { view: "junk" }, mailboxes: 1 },
  { name: "archive", q: { view: "archive" }, mailboxes: 1 },
  { name: "starred", q: { view: "starred" }, mailboxes: 1 },
  { name: "folder (Sent by id)", q: { view: "folder", folder: "Sent" }, mailboxes: 1 },
  { name: "one mailbox of two", q: { view: "inbox", one: true }, mailboxes: 2, sameDomain: false },
  { name: "domain group", q: { view: "inbox", domain: "one.test" }, mailboxes: 2, sameDomain: true },
  { name: "All inboxes", q: { view: "inbox" }, mailboxes: 2, sameDomain: false },
] as const;

/** Threads (by shape) each view lists with this fixture: these must change, the others must not. */
const IN_VIEW: Record<(typeof BULK_VIEWS)[number]["name"], string> = {
  inbox: "AB", unread: "AB", sent: "AC", drafts: "A", trash: "B", junk: "C", archive: "", starred: "", "folder (Sent by id)": "AC",
  // The first mailbox holds A and C, the second B: one mailbox's Inbox is A only.
  "one mailbox of two": "A", "domain group": "AB", "All inboxes": "AB",
};

describe("read/unread on a whole view × views (TASK-045)", () => {
  for (const v of BULK_VIEWS)
    for (const action of ["markRead", "markUnread"] as const)
      it(`${action} all in ${v.name}`, async () => {
        const run = randomUUID().slice(0, 8);
        const seen = action === "markUnread";
        const bulk = await world(`${run}a`, v.mailboxes === 2, "sameDomain" in v && v.sameDomain, seen);
        const byIds = await world(`${run}b`, v.mailboxes === 2, "sameDomain" in v && v.sameDomain, seen);
        const query = (w: typeof bulk) => {
          const q: Record<string, unknown> = { view: v.q.view };
          if ("unread" in v.q) q.unread = v.q.unread;
          if ("folder" in v.q) q.folderId = folders.get(w.boxes[0]!)![v.q.folder];
          if ("one" in v.q) q.mailboxId = w.boxes[0];
          if ("domain" in v.q) q.domain = v.q.domain;
          return q;
        };
        const post = (p: Principal, path: string, body: unknown) =>
          fetch(`${t.url}/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...asPrincipal(p) }, body: JSON.stringify(body) });

        const res = await post(bulk.p, "/threads/actions/all", { action, ...query(bulk) });
        expect(res.status).toBe(200);
        const out = (await res.json()) as { threads: number; changed: number };

        // The same through the list: every page's ids, then the id action (only when the view lists any).
        const listed: string[] = [];
        let cursor: string | null = null;
        do {
          const params = new URLSearchParams(Object.entries({ ...query(byIds), limit: 1, ...(cursor ? { cursor } : {}) }).map(([k, x]): [string, string] => [k, String(x)]));
          const page = (await (await fetch(`${t.url}/api/v1/threads?${params}`, { headers: asPrincipal(byIds.p) })).json()) as { items: { id: string }[]; nextCursor: string | null };
          listed.push(...page.items.map((i) => i.id));
          cursor = page.nextCursor;
        } while (cursor);
        if (listed.length) expect((await post(byIds.p, "/threads/actions", { threadIds: listed, action, view: v.q.view })).status).toBe(200);

        const state = async (w: typeof bulk) =>
          Object.fromEntries(await Promise.all((["A", "B", "C"] as const).map(async (k) => [k, (await Promise.all(w.shapes[k].messages.map(seenOf))).join(" ")] as const)));
        const before = seen ? "r" : "u";
        const after = await state(bulk);
        expect(after).toEqual(await state(byIds));
        // Unread lists only threads with unread mail: marking them unread finds nothing to change.
        const expected = v.name === "unread" && action === "markUnread" ? "" : IN_VIEW[v.name];
        for (const k of ["A", "B", "C"] as const) {
          const untouched = bulk.shapes[k].messages.map(() => before).join(" ");
          if (expected.includes(k)) expect(after[k], `${k} changes`).not.toBe(untouched);
          else expect(after[k], `${k} stays`).toBe(untouched);
        }
        expect(out.threads).toBe(expected.length);
      });
});
