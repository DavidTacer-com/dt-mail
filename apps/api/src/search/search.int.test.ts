import { randomUUID } from "node:crypto";
import { addressText, DEFAULT_TENANT_ID, writeSearchDocuments, type FolderSpecialUse, type MailAddress } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { encodeCursor } from "../common/cursor.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// TASK-020: GET /search over the real schema. Synthetic mail only (DEVELOPMENT-RULES §17): made-up words and
// addresses under example.test. Search documents are written as the worker writes them (writeSearchDocuments).

let t: IntApp;
let alice: Principal;
let bob: Principal;
const MB = { main: "", second: "", bob: "" };
const F: Record<string, string> = {};
const T: Record<string, string> = {};
const day = 86_400_000;
const base = Date.UTC(2026, 9, 1);
let uid = 1;

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function get(as: Principal, path: string): Promise<{ status: number; cache: string | null; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, { headers: asPrincipal(as) });
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Body };
}

/** Thread ids of a search (all pages joined); `extra` adds query parameters. */
async function search(as: Principal, q: string, extra: Record<string, string> = {}): Promise<string[]> {
  const res = await get(as, `/search?${new URLSearchParams({ q, ...extra })}`);
  expect(res.status, JSON.stringify(res.body.error)).toBe(200);
  return (res.body.items as { id: string }[]).map((i) => i.id);
}

async function folder(mailboxId: string, path: string, role: FolderSpecialUse | null = null): Promise<string> {
  const row = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

interface Msg {
  /** Days after `base`; an hour offset is allowed for date tests. */
  at: number;
  subject?: string;
  from?: MailAddress[];
  to?: MailAddress[];
  cc?: MailAddress[];
  body?: string;
  seen?: boolean;
  flagged?: boolean;
  attachments?: boolean;
  draft?: boolean;
  in: string[];
}

/** A thread with its messages, locations and search documents, stored as sync and the indexer store them. */
async function thread(mailboxId: string, msgs: Msg[]): Promise<string> {
  const at = (m: Msg) => new Date(base + m.at * day);
  const th = await t.t.db
    .insertInto("threads")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      first_message_at: new Date(Math.min(...msgs.map((m) => at(m).getTime()))),
      last_message_at: new Date(Math.max(...msgs.map((m) => at(m).getTime()))),
      message_count: msgs.length,
      unread_count: msgs.filter((m) => m.seen === false).length,
      flagged: msgs.some((m) => m.flagged),
      has_attachments: msgs.some((m) => m.attachments),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const m of msgs) {
    const from = m.from ?? [{ name: "Sender", address: "sender@example.test" }];
    const to = m.to ?? [{ name: "", address: "reader@example.test" }];
    const row = await t.t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: mailboxId,
        identity_key: `m:${randomUUID()}`,
        subject: m.subject ?? "Note",
        from_addrs: JSON.stringify(from),
        to_addrs: JSON.stringify(to),
        cc_addrs: JSON.stringify(m.cc ?? []),
        reply_to_addrs: JSON.stringify([]),
        received_at: at(m),
        size: 10,
        seen: m.seen ?? true,
        flagged: m.flagged ?? false,
        draft: m.draft ?? false,
        has_attachments: m.attachments ?? false,
        body_state: "fetched",
        thread_id: th.id,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const folderId of m.in) {
      await t.t.db
        .insertInto("message_locations")
        .values({ folder_id: folderId, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: m.seen ?? true, flagged: m.flagged ?? false, draft: m.draft ?? false })
        .execute();
    }
    await writeSearchDocuments(t.t.db, [
      { messageId: row.id, tenantId: DEFAULT_TENANT_ID, mailboxId, subject: m.subject ?? "Note", from: addressText(from), to: addressText([...to, ...(m.cc ?? [])]), body: m.body ?? "" },
    ]);
  }
  return th.id;
}

beforeAll(async () => {
  t = await createIntApp();
  MB.main = await createTestMailbox(t.t.db, { address: "alice@example.test" });
  const owner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.main).executeTakeFirstOrThrow();
  alice = { tenantId: DEFAULT_TENANT_ID, userId: owner.user_id };
  MB.second = await createTestMailbox(t.t.db, { address: "alice.two@example.test", userId: alice.userId });
  MB.bob = await createTestMailbox(t.t.db, { address: "bob@example.test" });
  const bobOwner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.bob).executeTakeFirstOrThrow();
  bob = { tenantId: DEFAULT_TENANT_ID, userId: bobOwner.user_id };
  for (const [key, mb, path, role] of [
    ["inbox", MB.main, "INBOX", "inbox"],
    ["sent", MB.main, "Sent", "sent"],
    ["drafts", MB.main, "Drafts", "drafts"],
    ["archive", MB.main, "Archive", "archive"],
    ["trash", MB.main, "Trash", "trash"],
    ["spam", MB.main, "Junk", "junk"],
    ["work", MB.main, "Work", null],
    ["inbox2", MB.second, "INBOX", "inbox"],
    ["bobInbox", MB.bob, "INBOX", "inbox"],
  ] as const) {
    F[key] = await folder(mb, path, role);
  }

  T.posta = await thread(MB.main, [{ at: 1, subject: "Pošta za četrtek", from: [{ name: "Žiga Kovač", address: "ziga.kovac@primer.example.test" }], body: "Kvarkel zebrafjord", in: [F.inbox!] }]);
  T.report = await thread(MB.main, [
    { at: 2, subject: "Weekly report", to: [{ name: "Mira Lenko", address: "mira@team.example.test" }], body: "numbers for the quarter", in: [F.inbox!] },
    // Unread, starred, with an attachment, but without the word "quarter".
    { at: 3, subject: "Re: Weekly report", cc: [{ name: "Oto Brin", address: "oto@team.example.test" }], body: "see the attached sheet", seen: false, flagged: true, attachments: true, in: [F.inbox!] },
  ]);
  T.sent = await thread(MB.main, [{ at: 4, subject: "Holiday plans", from: [{ name: "Alice", address: "alice@example.test" }], body: "zebrafjord trip", in: [F.sent!] }]);
  T.draft = await thread(MB.main, [{ at: 5, subject: "Draft idea", body: "glimmerstone", draft: true, in: [F.drafts!] }]);
  T.archived = await thread(MB.main, [{ at: 6, subject: "Old invoice", body: "glimmerstone archived copy", in: [F.archive!] }]);
  T.trashed = await thread(MB.main, [{ at: 7, subject: "Deleted note", body: "glimmerstone in the bin", in: [F.trash!] }]);
  T.spam = await thread(MB.main, [{ at: 8, subject: "Win a prize", body: "glimmerstone lottery", in: [F.spam!] }]);
  T.work = await thread(MB.main, [{ at: 9, subject: "Phrase test", body: "the quick brown fox jumps", in: [F.work!] }]);
  T.reverse = await thread(MB.main, [{ at: 10, subject: "Reverse phrase", body: "brown quick fox", in: [F.work!] }]);
  T.second = await thread(MB.second, [{ at: 11, subject: "Second box", body: "zebrafjord secondbox", in: [F.inbox2!] }]);
  T.bob = await thread(MB.bob, [{ at: 12, subject: "Pošta for bob zebrafjord", from: [{ name: "Žiga Kovač", address: "ziga.kovac@primer.example.test" }], body: "kvarkel glimmerstone", in: [F.bobInbox!] }]);
  // Five threads for paging; the last two share lastMessageAt (ties by id desc).
  for (const i of [0, 1, 2, 3]) T[`page${i}`] = await thread(MB.main, [{ at: 20 + i, subject: `Paging ${i}`, body: "pagewordz", in: [F.inbox!] }]);
  T.page4 = await thread(MB.main, [{ at: 23, subject: "Paging 4", body: "pagewordz", in: [F.inbox!] }]);
  // Snoozed (TASK-080): hidden from the Inbox, listed in Snoozed.
  T.snoozed = await thread(MB.main, [{ at: 13, subject: "Snoozed one", body: "snoozewordz", in: [F.inbox!] }]);
  await t.t.db.updateTable("threads").set({ snoozed_until: new Date(Date.UTC(2099, 0, 1)), snoozed_at: new Date(base) }).where("id", "=", T.snoozed).execute();
  // Dates: 2026-11-10 00:30 in Ljubljana is 2026-11-09 23:30 UTC.
  T.lateNight = await thread(MB.main, [{ at: Date.UTC(2026, 10, 9, 23, 30) / day - base / day, subject: "Late night", body: "datewordz", in: [F.inbox!] }]);
});
afterAll(async () => {
  await t?.close();
});

describe("GET /api/v1/search", () => {
  it("returns thread summaries like the thread list, no-store", async () => {
    const res = await get(alice, `/search?q=kvarkel`);
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    const list = await get(alice, `/threads?mailboxId=${MB.main}&limit=100`);
    const same = (list.body.items as { id: string }[]).find((i) => i.id === T.posta);
    expect(res.body.items).toEqual([same]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("matches with and without diacritics, any case, the last word as a prefix", async () => {
    expect(await search(alice, "pošta")).toEqual([T.posta]);
    expect(await search(alice, "POSTA cetrtek")).toEqual([T.posta]);
    expect(await search(alice, "četr")).toEqual([T.posta]);
    expect(await search(alice, "zebraf")).toEqual([T.second, T.sent, T.posta]);
    // Only the last word is a prefix.
    expect(await search(alice, "zebraf trip")).toEqual([]);
  });

  it("from:, to: (To and Cc) and subject: match their own part only", async () => {
    expect(await search(alice, "from:ziga")).toEqual([T.posta]);
    expect(await search(alice, "from:kovač")).toEqual([T.posta]);
    expect(await search(alice, "from:ziga.kovac@primer.example.test")).toEqual([T.posta]);
    expect(await search(alice, "from:primer.example.test")).toEqual([T.posta]);
    expect(await search(alice, 'from:"Žiga Kovač"')).toEqual([T.posta]);
    expect(await search(alice, "to:mira")).toEqual([T.report]);
    expect(await search(alice, "to:oto@team.example.test")).toEqual([T.report]);
    expect(await search(alice, "to:ziga")).toEqual([]);
    expect(await search(alice, "subject:weekly")).toEqual([T.report]);
    expect(await search(alice, "subject:quarter")).toEqual([]);
    expect(await search(alice, "quarter")).toEqual([T.report]);
  });

  it("phrases keep word order; negation leaves out words, phrases and operators", async () => {
    expect(await search(alice, '"quick brown"')).toEqual([T.work]);
    expect(await search(alice, "quick brown")).toEqual([T.reverse, T.work]);
    expect(await search(alice, 'fox -"quick brown"')).toEqual([T.reverse]);
    expect(await search(alice, "zebrafjord -trip")).toEqual([T.second, T.posta]);
    expect(await search(alice, "zebrafjord -from:alice")).toEqual([T.second, T.posta]);
    expect(await search(alice, "zebrafjord -in:sent")).toEqual([T.second, T.posta]);
  });

  it("has:attachment, is:unread, is:starred apply to one message with the other terms", async () => {
    expect(await search(alice, "has:attachment")).toEqual([T.report]);
    expect(await search(alice, "is:unread")).toEqual([T.report]);
    expect(await search(alice, "is:starred")).toEqual([T.report]);
    expect(await search(alice, "weekly is:unread")).toEqual([T.report]);
    // "quarter" is only in the read message: no single message has both.
    expect(await search(alice, "quarter is:unread")).toEqual([]);
    expect(await search(alice, "quarter -is:unread -has:attachment -is:starred")).toEqual([T.report]);
  });

  it("in:<folder>; Trash and Spam only when asked for", async () => {
    expect(await search(alice, "glimmerstone")).toEqual([T.archived, T.draft]);
    expect(await search(alice, "glimmerstone in:archive")).toEqual([T.archived]);
    expect(await search(alice, "glimmerstone in:drafts")).toEqual([T.draft]);
    expect(await search(alice, "glimmerstone in:trash")).toEqual([T.trashed]);
    expect(await search(alice, "glimmerstone in:spam")).toEqual([T.spam]);
    expect(await search(alice, "in:sent")).toEqual([T.sent]);
    expect(await search(alice, "kvarkel in:inbox")).toEqual([T.posta]);
    expect(await search(alice, "kvarkel in:sent")).toEqual([]);
    expect(await search(alice, "glimmerstone -in:drafts")).toEqual([T.archived]);
  });

  it("before:/after: are days in the client's time zone (after includes the day, before excludes it)", async () => {
    expect(await search(alice, "datewordz after:2026-11-10")).toEqual([]);
    expect(await search(alice, "datewordz after:2026-11-10", { tz: "Europe/Ljubljana" })).toEqual([T.lateNight]);
    expect(await search(alice, "datewordz before:2026-11-10")).toEqual([T.lateNight]);
    expect(await search(alice, "datewordz before:2026-11-10", { tz: "Europe/Ljubljana" })).toEqual([]);
    expect(await search(alice, "datewordz after:2026-11-09 before:2026-11-10")).toEqual([T.lateNight]);
    expect(await search(alice, "datewordz -after:2026-11-09")).toEqual([]);
  });

  it("unknown operators and values are text (the words in order, as typed)", async () => {
    expect(await search(alice, "kvarkel:zebrafjord")).toEqual([T.posta]);
    expect(await search(alice, "zebrafjord:kvarkel")).toEqual([]);
    // Not a folder or flag: the text "in kvarkel" / "is kvarkel", which no message has.
    expect(await search(alice, "in:kvarkel")).toEqual([]);
    expect(await search(alice, "is:kvarkel")).toEqual([]);
  });

  it("a query with nothing to search for is an empty page", async () => {
    expect(await search(alice, "-")).toEqual([]);
    expect(await search(alice, "!!! ??")).toEqual([]);
    expect(await search(alice, "from:")).toEqual([]);
  });

  it("input cannot break the tsquery syntax", async () => {
    for (const q of ["'", "\\", "a'b", "x' | 'y", "a & b", "(c", "!", ":*", "<->", "a:b:c", '"', "'kvarkel'"]) {
      const res = await get(alice, `/search?${new URLSearchParams({ q })}`);
      expect(res.status, q).toBe(200);
    }
    expect(await search(alice, "'kvarkel'")).toEqual([T.posta]);
  });

  it("keyset pages: limit, nextCursor, ties by id desc, no duplicates", async () => {
    const tie = [T.page3!, T.page4!].sort().reverse();
    const expected = [...tie, T.page2!, T.page1!, T.page0!];
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 4 && (i === 0 || cursor); i++) {
      const res = await get(alice, `/search?${new URLSearchParams({ q: "pagewordz", limit: "2", ...(cursor ? { cursor } : {}) })}`);
      expect(res.status).toBe(200);
      seen.push(...(res.body.items as { id: string }[]).map((x) => x.id));
      cursor = res.body.nextCursor as string | null;
    }
    expect(seen).toEqual(expected);
    expect(cursor).toBeNull();
  });

  it("follows the mailbox scope: All inboxes, one mailbox", async () => {
    expect(await search(alice, "zebrafjord")).toEqual([T.second, T.sent, T.posta]);
    expect(await search(alice, "zebrafjord", { mailboxId: MB.second })).toEqual([T.second]);
    expect(await search(alice, "zebrafjord", { mailboxId: MB.main })).toEqual([T.sent, T.posta]);
  });

  it("never finds another user's mail: not by words, operators, scope or cursor", async () => {
    for (const q of ["zebrafjord", "glimmerstone", "kvarkel", "pošta", "from:ziga", "subject:bob", "in:inbox", "is:unread", "has:attachment"]) {
      expect(await search(alice, q), q).not.toContain(T.bob);
    }
    expect(await search(bob, "zebrafjord")).toEqual([T.bob]);
    expect(await search(bob, "kvarkel")).toEqual([T.bob]);
    expect(await search(bob, "quarter")).toEqual([]);
    expect(await search(bob, "in:inbox")).toEqual([T.bob]);
    // Bob's mailbox through Alice's request, and Alice's through Bob's: 404, nothing listed.
    const foreign = await get(alice, `/search?${new URLSearchParams({ q: "zebrafjord", mailboxId: MB.bob })}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("not_found");
    expect((await get(bob, `/search?${new URLSearchParams({ q: "zebrafjord", mailboxId: MB.main })}`)).status).toBe(404);
    // A cursor positioned just after Bob's thread finds only Alice's older ones.
    const bobRow = await t.t.db.selectFrom("threads").select("last_message_at").where("id", "=", T.bob!).executeTakeFirstOrThrow();
    const cursor = encodeCursor({ lastMessageAt: new Date(bobRow.last_message_at!.getTime() + 1).toISOString(), id: T.bob! });
    expect(await search(alice, "zebrafjord", { cursor })).toEqual([T.second, T.sent, T.posta]);
    // A user without mailboxes finds nothing.
    expect(await search(await t.newUser(), "zebrafjord")).toEqual([]);
  });

  it("view searches only what the open view lists (TASK-080)", async () => {
    // Without view every folder except Trash and Spam, as before.
    expect(await search(alice, "zebrafjord")).toEqual([T.second, T.sent, T.posta]);
    expect(await search(alice, "zebrafjord", { view: "sent" })).toEqual([T.sent]);
    expect(await search(alice, "zebrafjord", { view: "inbox" })).toEqual([T.second, T.posta]);
    expect(await search(alice, "zebrafjord", { view: "inbox", mailboxId: MB.main })).toEqual([T.posta]);
    expect(await search(alice, "zebrafjord", { view: "archive" })).toEqual([]);
    expect(await search(alice, "glimmerstone", { view: "archive" })).toEqual([T.archived]);
    expect(await search(alice, "glimmerstone", { view: "drafts" })).toEqual([T.draft]);
    // Trash and Spam are searched when they are the open view.
    expect(await search(alice, "glimmerstone", { view: "trash" })).toEqual([T.trashed]);
    expect(await search(alice, "glimmerstone", { view: "junk" })).toEqual([T.spam]);
    // A user folder.
    expect(await search(alice, "fox", { view: "folder", folderId: F.work! })).toEqual([T.reverse, T.work]);
    expect(await search(alice, "zebrafjord", { view: "folder", folderId: F.work! })).toEqual([]);
    // Starred, and the web's Unread (Inbox + unread): the thread filters of their lists.
    expect(await search(alice, "weekly", { view: "starred" })).toEqual([T.report]);
    expect(await search(alice, "kvarkel", { view: "starred" })).toEqual([]);
    expect(await search(alice, "weekly", { view: "inbox", unread: "true" })).toEqual([T.report]);
    expect(await search(alice, "kvarkel", { view: "inbox", unread: "true" })).toEqual([]);
    // Snoozed threads: not in the Inbox's results, only in Snoozed's.
    expect(await search(alice, "snoozewordz")).toEqual([T.snoozed]);
    expect(await search(alice, "snoozewordz", { view: "inbox" })).toEqual([]);
    expect(await search(alice, "snoozewordz", { view: "snoozed" })).toEqual([T.snoozed]);
    expect(await search(alice, "kvarkel", { view: "snoozed" })).toEqual([]);
    // Operators still apply within the view.
    expect(await search(alice, "zebrafjord in:inbox", { view: "sent" })).toEqual([]);
    expect(await search(alice, "has:attachment", { view: "inbox" })).toEqual([T.report]);
    expect(await search(alice, "has:attachment", { view: "sent" })).toEqual([]);
  });

  it("view never reaches another user's mail; folderId and unread need a view", async () => {
    expect(await search(bob, "zebrafjord", { view: "inbox" })).toEqual([T.bob]);
    expect(await search(alice, "zebrafjord", { view: "inbox" })).not.toContain(T.bob);
    const foreign = await get(alice, `/search?${new URLSearchParams({ q: "zebrafjord", view: "folder", folderId: F.bobInbox! })}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("not_found");
    // Alice's folder outside the asked mailbox: 404 too.
    expect((await get(alice, `/search?${new URLSearchParams({ q: "x", view: "folder", folderId: F.work!, mailboxId: MB.second })}`)).status).toBe(404);
    const issue = async (qs: string) => {
      const res = await get(alice, `/search?${qs}`);
      return [res.status, res.body.error?.details?.[0]?.field, res.body.error?.details?.[0]?.issue];
    };
    expect(await issue(`q=x&folderId=${F.work!}`)).toEqual([400, "folderId", "not_allowed"]);
    expect(await issue("q=x&view=folder")).toEqual([400, "folderId", "required"]);
    expect(await issue(`q=x&view=inbox&folderId=${F.work!}`)).toEqual([400, "folderId", "not_allowed"]);
    expect(await issue("q=x&unread=true")).toEqual([400, "unread", "not_allowed"]);
    expect((await get(alice, "/search?q=x&view=everything")).status).toBe(400);
    expect((await get(alice, "/search?q=x&view=inbox&unread=maybe")).status).toBe(400);
  });

  it("validates q, tz, cursor and limit", async () => {
    const status = async (qs: string) => (await get(alice, `/search?${qs}`)).status;
    expect(await status("")).toBe(400);
    expect(await status("q=")).toBe(400);
    expect(await status(`q=${"a".repeat(500)}`)).toBe(200);
    expect(await status(`q=${"a".repeat(501)}`)).toBe(400);
    expect(await status("q=x&tz=Mars%2FOlympus")).toBe(400);
    expect(await status("q=x&tz=Europe%2FLjubljana")).toBe(200);
    expect(await status("q=x&cursor=nope")).toBe(400);
    expect(await status("q=x&limit=0")).toBe(400);
    expect(await status("q=x&limit=101")).toBe(400);
    expect(await status("q=x&mailboxId=not-a-uuid")).toBe(400);
  });
});
