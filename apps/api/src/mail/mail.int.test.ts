import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VAULT } from "../auth/vault.provider.js";
import type { Principal } from "../auth/principal.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { encodeCursor } from "../common/cursor.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// Synthetic mail only (DEVELOPMENT-RULES §17). Rows are inserted as the sync engine would store them.

let t: IntApp;
let noVault: IntApp;
let alice: Principal;
let bob: Principal;
const A = { main: "", second: "" };
let bobMailbox = "";
const F: Record<string, string> = {};
const day = 86_400_000;
const base = Date.UTC(2026, 9, 1);
let uid = 1;

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function get(as: Principal | null, path: string, app: IntApp = t): Promise<{ status: number; cache: string | null; body: Body }> {
  const res = await fetch(`${app.url}/api/v1${path}`, { headers: as ? asPrincipal(as) : {} });
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Body };
}

async function principalOf(mailboxId: string): Promise<Principal> {
  const row = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  return { tenantId: DEFAULT_TENANT_ID, userId: row.user_id };
}

async function folder(mailboxId: string, path: string, role: FolderSpecialUse | null = null, missing = false): Promise<string> {
  const row = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: role ? "server" : null, missing_since: missing ? new Date() : null, uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

interface Msg {
  at: number;
  from?: { name: string; address: string }[];
  subject?: string;
  seen?: boolean;
  draft?: boolean;
  snippet?: string;
  bodyState?: "pending" | "fetched" | "failed";
  /** folder id → location flags */
  in: [string, { flagged?: boolean; draft?: boolean; seen?: boolean }?][];
}

/** A thread with its messages and locations; aggregates as refreshThreads computes them. Returns thread and message ids. */
async function thread(mailboxId: string, msgs: Msg[], extra: { hasAttachments?: boolean } = {}): Promise<{ id: string; messages: string[] }> {
  const last = Math.max(...msgs.map((m) => m.at));
  const flagged = msgs.some((m) => m.in.some(([, o]) => o?.flagged));
  const th = await t.t.db
    .insertInto("threads")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      first_message_at: new Date(base + Math.min(...msgs.map((m) => m.at)) * day),
      last_message_at: new Date(base + last * day),
      message_count: msgs.length,
      unread_count: msgs.filter((m) => m.seen === false).length,
      flagged,
      has_attachments: extra.hasAttachments ?? false,
      snippet: [...msgs].sort((a, b) => b.at - a.at).find((m) => m.snippet)?.snippet ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const m of msgs) {
    const row = await t.t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: mailboxId,
        identity_key: `m:${randomUUID()}`,
        subject: m.subject ?? "Plan",
        from_addrs: JSON.stringify(m.from ?? [{ name: "Ana", address: "ana@example.test" }]),
        to_addrs: JSON.stringify([{ name: "", address: "to@example.test" }]),
        reply_to_addrs: JSON.stringify([]),
        received_at: new Date(base + m.at * day),
        sent_at: new Date(base + m.at * day - 1000),
        size: 10,
        seen: m.seen ?? true,
        draft: m.draft ?? false,
        flagged: m.in.some(([, o]) => o?.flagged),
        snippet: m.snippet ?? null,
        body_state: m.bodyState ?? "pending",
        thread_id: th.id,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(row.id);
    for (const [folderId, o] of m.in) {
      await t.t.db
        .insertInto("message_locations")
        .values({ folder_id: folderId, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, flagged: o?.flagged ?? false, draft: o?.draft ?? false, seen: o?.seen ?? m.seen ?? true })
        .execute();
    }
  }
  return { id: th.id, messages: ids };
}

const T: Record<string, { id: string; messages: string[] }> = {};
const caps = () => t.app.get(CapabilityUrls);

beforeAll(async () => {
  t = await createIntApp();
  A.main = await createTestMailbox(t.t.db, { address: "alice@example.test" });
  alice = await principalOf(A.main);
  A.second = await createTestMailbox(t.t.db, { address: "Alice.Two@example.test", userId: alice.userId });
  bobMailbox = await createTestMailbox(t.t.db, { address: "bob@example.test" });
  bob = await principalOf(bobMailbox);
  for (const [key, mb, path, role] of [
    ["inbox", A.main, "INBOX", "inbox"],
    ["sent", A.main, "Sent", "sent"],
    ["trash", A.main, "Trash", "trash"],
    ["junk", A.main, "Junk", "junk"],
    ["archive", A.main, "Archive", "archive"],
    ["drafts", A.main, "Drafts", "drafts"],
    ["work", A.main, "Work", null],
    ["inbox2", A.second, "INBOX", "inbox"],
    ["bobInbox", bobMailbox, "INBOX", "inbox"],
  ] as const) {
    F[key] = await folder(mb, path, role);
  }
  F.gone = await folder(A.main, "Gone", null, true);

  // A conversation: Ana → Alice (sent) → Bea, Ana again, Cid, Dan, Eve: participants deduped, first 4 in thread order.
  T.conv = await thread(A.main, [
    { at: 1, subject: "Plan for Q4", from: [{ name: "Ana", address: "ana@example.test" }], in: [[F.inbox!]] },
    { at: 2, subject: "Re: Plan for Q4", from: [{ name: "Alice", address: "ALICE@example.test" }], in: [[F.sent!]] },
    { at: 3, subject: "Re: Plan for Q4", from: [{ name: "", address: "bea@example.test" }, { name: "Ana Again", address: "Ana@Example.test" }], seen: false, in: [[F.inbox!]] },
    { at: 4, from: [{ name: "Cid", address: "cid@example.test" }], seen: false, in: [[F.inbox!], [F.gone!]], snippet: "latest words" },
    { at: 5, from: [{ name: "Dan", address: "dan@example.test" }], draft: true, in: [[F.drafts!, { draft: true }]] },
  ]);
  T.starredInTrash = await thread(A.main, [{ at: 6, in: [[F.trash!, { flagged: true }]] }]);
  T.starred = await thread(A.main, [{ at: 7, in: [[F.work!, { flagged: true }]] }]);
  T.junk = await thread(A.main, [{ at: 8, in: [[F.junk!]] }]);
  T.archived = await thread(A.main, [{ at: 9, in: [[F.archive!]] }]);
  T.draftOutside = await thread(A.main, [{ at: 10, draft: true, in: [[F.work!, { draft: true }]] }]);
  T.second = await thread(A.second, [{ at: 11, seen: false, in: [[F.inbox2!]] }]);
  T.bob = await thread(bobMailbox, [{ at: 12, in: [[F.bobInbox!]] }]);
  // Same lastMessageAt: ordered by id desc.
  T.tieA = await thread(A.main, [{ at: 0, in: [[F.inbox!]] }]);
  T.tieB = await thread(A.main, [{ at: 0, in: [[F.inbox!]] }]);
});
afterAll(async () => {
  await t?.close();
  await noVault?.close();
});

const ids = (body: Body) => (body.items as { id: string }[]).map((i) => i.id);
const tieOrder = () => [T.tieA!.id, T.tieB!.id].sort().reverse();

describe("GET /api/v1/threads", () => {
  it("inbox is unified over the caller's mailboxes, newest first, ties by id desc; nobody else's threads", async () => {
    const res = await get(alice, "/threads");
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    expect(ids(res.body)).toEqual([T.second!.id, T.conv!.id, ...tieOrder()]);
    expect(res.body.nextCursor).toBeNull();
    expect(ids((await get(bob, "/threads?view=inbox")).body)).toEqual([T.bob!.id]);
  });

  it("summary: first subject, latest snippet, counts, drafts, senders deduped in thread order (max 4), isSelf, live folders only", async () => {
    const res = await get(alice, `/threads?mailboxId=${A.main}`);
    const conv = (res.body.items as Record<string, unknown>[]).find((i) => i.id === T.conv!.id)!;
    expect(conv).toEqual({
      id: T.conv!.id,
      mailboxId: A.main,
      subject: "Plan for Q4",
      snippet: "latest words",
      lastMessageAt: new Date(base + 5 * day).toISOString(),
      messageCount: 5,
      unreadCount: 2,
      draftCount: 1,
      flagged: false,
      hasAttachments: false,
      participants: [
        { name: "Ana", address: "ana@example.test", isSelf: false },
        { name: "Alice", address: "ALICE@example.test", isSelf: true },
        { name: null, address: "bea@example.test", isSelf: false },
        { name: "Cid", address: "cid@example.test", isSelf: false },
      ],
      folderIds: [F.inbox!, F.sent!, F.drafts!].sort(),
      snoozedUntil: null,
      wokeAt: null,
    });
  });

  it("views: sent, trash, junk, archive, starred (not in Trash/Junk), drafts (Drafts or draft flag outside Trash/Junk), folder", async () => {
    const view = async (qs: string) => ids((await get(alice, `/threads?${qs}`)).body);
    expect(await view("view=sent")).toEqual([T.conv!.id]);
    expect(await view("view=trash")).toEqual([T.starredInTrash!.id]);
    expect(await view("view=junk")).toEqual([T.junk!.id]);
    expect(await view("view=archive")).toEqual([T.archived!.id]);
    expect(await view("view=starred")).toEqual([T.starred!.id]);
    expect(await view("view=drafts")).toEqual([T.draftOutside!.id, T.conv!.id]);
    expect(await view(`view=folder&folderId=${F.work}`)).toEqual([T.draftOutside!.id, T.starred!.id]);
    // A mailbox without that role folder: empty, not an error.
    expect(await view(`view=archive&mailboxId=${A.second}`)).toEqual([]);
  });

  it("unread=true / false filter on the thread's unread count", async () => {
    expect(ids((await get(alice, "/threads?unread=true")).body)).toEqual([T.second!.id, T.conv!.id]);
    expect(ids((await get(alice, "/threads?unread=false")).body)).toEqual(tieOrder());
    expect((await get(alice, "/threads?unread=yes")).body.error).toMatchObject({ code: "validation_failed", details: [{ field: "unread" }] });
  });

  it("unread=true (the Unread view): one mailbox or all, cursor-paginated, never another user's threads, uses the partial index", async () => {
    // Extra rows for this test only (removed at the end): an unread thread of bob's in his inbox, newer than every one of
    // alice's, and an unread thread of alice's outside the inbox.
    const bobUnread = await thread(bobMailbox, [{ at: 20, seen: false, in: [[F.bobInbox!]] }]);
    const archivedUnread = await thread(A.main, [{ at: 21, seen: false, in: [[F.archive!]] }]);
    try {
      expect(ids((await get(alice, "/threads?view=inbox&unread=true")).body)).toEqual([T.second!.id, T.conv!.id]);
      expect(ids((await get(alice, `/threads?view=inbox&unread=true&mailboxId=${A.main}`)).body)).toEqual([T.conv!.id]);
      expect(ids((await get(alice, `/threads?view=inbox&unread=true&mailboxId=${A.second}`)).body)).toEqual([T.second!.id]);
      // Walk page by page (limit 1): each unread inbox thread once, then the end; bob's never.
      const seen: string[] = [];
      let cursor: unknown = undefined;
      for (let i = 0; i < 5; i++) {
        const page = await get(alice, `/threads?view=inbox&unread=true&limit=1${cursor ? `&cursor=${String(cursor)}` : ""}`);
        expect(page.status).toBe(200);
        seen.push(...ids(page.body));
        cursor = page.body.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual([T.second!.id, T.conv!.id]);
      expect(cursor).toBeNull();
      expect(ids((await get(bob, "/threads?view=inbox&unread=true")).body)).toEqual([bobUnread.id]);
      expect(ids((await get(bob, "/threads?view=inbox&unread=true")).body)).not.toContain(T.conv!.id);
      // bob's mailbox as alice's scope: 404, never his threads.
      const foreign = await get(alice, `/threads?view=inbox&unread=true&mailboxId=${bobMailbox}`);
      expect(foreign.status).toBe(404);
      expect(JSON.stringify(foreign.body)).not.toContain(bobUnread.id);
      // The unread thread in Archive is in the archive's unread list, not in the Unread (inbox) view.
      expect(ids((await get(alice, "/threads?view=archive&unread=true")).body)).toEqual([archivedUnread.id]);

      // The keyset query of one mailbox's unread list can use the partial index (sequential scans off: the tables are tiny).
      const plan = await t.t.db.transaction().execute(async (trx) => {
        await sql`set local enable_seqscan = off`.execute(trx);
        const r = await sql<{ "QUERY PLAN": string }>`explain select t.id from threads t where t.tenant_id = ${DEFAULT_TENANT_ID}
          and t.mailbox_id = ${A.main}::uuid and t.last_message_at is not null and t.unread_count > 0
          order by t.last_message_at desc, t.id desc limit 51`.execute(trx);
        return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
      });
      expect(plan).toContain("threads_mailbox_unread");
    } finally {
      for (const th of [bobUnread, archivedUnread]) {
        await t.t.db.deleteFrom("message_locations").where("message_id", "in", th.messages).execute();
        await t.t.db.deleteFrom("messages").where("id", "in", th.messages).execute();
        await t.t.db.deleteFrom("threads").where("id", "=", th.id).execute();
      }
    }
  });

  it("a foreign or unknown mailbox or folder is 404; a missing folder is 404; folderId rules are 400", async () => {
    for (const qs of [`mailboxId=${bobMailbox}`, `mailboxId=${randomUUID()}`, `view=folder&folderId=${F.bobInbox}`, `view=folder&folderId=${F.gone}`, `view=folder&folderId=${F.inbox2}&mailboxId=${A.main}`]) {
      const res = await get(alice, `/threads?${qs}`);
      expect(res.status, qs).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
    }
    expect((await get(alice, "/threads?view=folder")).body.error).toMatchObject({ code: "validation_failed", details: [{ field: "folderId", issue: "required" }] });
    expect((await get(alice, `/threads?folderId=${F.inbox}`)).body.error).toMatchObject({ code: "validation_failed", details: [{ field: "folderId", issue: "not_allowed" }] });
    for (const qs of ["view=all", "mailboxId=NOT-A-UUID", `mailboxId=${A.main.toUpperCase()}`, "limit=0", "limit=101"]) {
      expect((await get(alice, `/threads?${qs}`)).status, qs).toBe(400);
    }
  });

  it("pages exactly at the limit (n-1, n, n+1) and a cursor walk returns every thread once", async () => {
    const all = ids((await get(alice, "/threads?view=folder&folderId=" + F.inbox)).body);
    expect(all).toHaveLength(3);
    const p1 = await get(alice, `/threads?view=folder&folderId=${F.inbox}&limit=2`);
    expect(ids(p1.body)).toEqual(all.slice(0, 2));
    expect(typeof p1.body.nextCursor).toBe("string");
    const p2 = await get(alice, `/threads?view=folder&folderId=${F.inbox}&limit=2&cursor=${p1.body.nextCursor}`);
    expect(ids(p2.body)).toEqual(all.slice(2));
    expect(p2.body.nextCursor).toBeNull();
    expect((await get(alice, `/threads?view=folder&folderId=${F.inbox}&limit=3`)).body.nextCursor).toBeNull();
    expect(ids((await get(alice, `/threads?view=folder&folderId=${F.inbox}&limit=4`)).body)).toEqual(all);
    // The cursor sits between the two tied threads: the second one still comes.
    const one = await get(alice, `/threads?view=folder&folderId=${F.inbox}&limit=2`);
    const rest = await get(alice, `/threads?view=folder&folderId=${F.inbox}&cursor=${one.body.nextCursor}`);
    expect([...ids(one.body), ...ids(rest.body)]).toEqual(all);
  });

  it("invalid cursors are 400; another user's cursor only moves within the caller's own threads", async () => {
    for (const c of ["x!", encodeCursor({ id: T.conv!.id }), encodeCursor({ lastMessageAt: "2026-01-01", id: T.conv!.id }), encodeCursor({ lastMessageAt: new Date().toISOString(), id: "1" })]) {
      expect((await get(alice, `/threads?cursor=${encodeURIComponent(c)}`)).body.error, c).toMatchObject({ code: "validation_failed", details: [{ field: "cursor", issue: "invalid" }] });
    }
    const far = encodeCursor({ lastMessageAt: new Date(base + 100 * day).toISOString(), id: T.second!.id });
    expect(ids((await get(bob, `/threads?cursor=${far}`)).body)).toEqual([T.bob!.id]);
  });

  it("defence in depth: a corrupt location linking another user's message to the caller's folder shows nothing of theirs", async () => {
    // The schema does not tie a location's folder and message to one mailbox; the list still filters threads by mailbox.
    const stray = await t.t.db.insertInto("message_locations").values({ folder_id: F.work!, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: T.bob!.messages[0]! }).returning("uid").executeTakeFirstOrThrow();
    try {
      expect(ids((await get(alice, `/threads?view=folder&folderId=${F.work}`)).body)).not.toContain(T.bob!.id);
    } finally {
      await t.t.db.deleteFrom("message_locations").where("folder_id", "=", F.work!).where("uid", "=", stray.uid).execute();
    }
  });

  it("defence in depth: another user's message pointing at the caller's thread leaks nothing (list and detail)", async () => {
    // The schema does not tie messages.thread_id to a thread of the same mailbox (review round 1).
    const stray = await t.t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: bobMailbox,
        identity_key: `m:${randomUUID()}`,
        subject: "AAA bob secret",
        from_addrs: JSON.stringify([{ name: "Bob Secret", address: "secret@bob.test" }]),
        received_at: new Date(base),
        size: 1,
        draft: true,
        thread_id: T.conv!.id,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: F.bobInbox!, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: stray.id }).execute();
    // And one of the caller's own other mailbox: a thread shows only messages of its own mailbox.
    const own = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: A.second, identity_key: `m:${randomUUID()}`, received_at: new Date(base), size: 1, thread_id: T.conv!.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      const list = JSON.stringify((await get(alice, `/threads?mailboxId=${A.main}`)).body);
      const detail = (await get(alice, `/threads/${T.conv!.id}`)).body as { subject: string; folderIds: string[]; messages: { id: string }[] };
      for (const text of [list, JSON.stringify(detail)]) {
        expect(text).not.toContain("bob secret");
        expect(text).not.toContain("secret@bob.test");
        expect(text).not.toContain(F.bobInbox!);
      }
      expect(detail.messages.map((m) => m.id)).toEqual(T.conv!.messages);
      const conv = ((await get(alice, `/threads?mailboxId=${A.main}`)).body.items as { id: string; draftCount: number }[]).find((i) => i.id === T.conv!.id)!;
      expect(conv.draftCount).toBe(1);
    } finally {
      await t.t.db.deleteFrom("messages").where("id", "in", [stray.id, own.id]).execute();
    }
  });

  it("a unified cursor walk over two mailboxes with limit 1 returns the same threads in the same order", async () => {
    const all = ids((await get(alice, "/threads")).body);
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const res: { body: Body } = await get(alice, `/threads?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      walked.push(...ids(res.body));
      cursor = res.body.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(walked).toEqual(all);
    // Both mailboxes are in the walk.
    expect(all).toContain(T.second!.id);
    expect(all).toContain(T.conv!.id);
  });

  it("a principal of another tenant (or a user without mailboxes) sees nothing", async () => {
    const { id: tenant } = await t.t.db.insertInto("tenants").values({ name: "Other", slug: `o-${randomUUID().slice(0, 8)}` }).returning("id").executeTakeFirstOrThrow();
    expect((await get({ tenantId: tenant, userId: alice.userId }, "/threads")).body).toEqual({ items: [], nextCursor: null });
    expect((await get(await t.newUser(), "/threads")).body).toEqual({ items: [], nextCursor: null });
    expect((await get({ tenantId: tenant, userId: alice.userId }, `/threads/${T.conv!.id}`)).status).toBe(404);
  });
});

describe("GET /api/v1/threads/:id", () => {
  it("returns the thread with its messages oldest first and their metadata", async () => {
    await t.t.db.insertInto("message_bodies").values({ message_id: T.conv!.messages[0]!, tenant_id: DEFAULT_TENANT_ID, text_body: "x", remote_images: 2 }).execute();
    await t.t.db
      .insertInto("attachments")
      .values([
        { tenant_id: DEFAULT_TENANT_ID, message_id: T.conv!.messages[0]!, part_id: "10", filename: "b.pdf", mime: "application/pdf", size: 300, inline: false },
        { tenant_id: DEFAULT_TENANT_ID, message_id: T.conv!.messages[0]!, part_id: "2", filename: null, mime: "image/png", size: 20, inline: true, content_id: "logo@x" },
      ])
      .execute();
    const draftId = (await t.t.db.insertInto("drafts").values({ tenant_id: DEFAULT_TENANT_ID, user_id: alice.userId, mailbox_id: A.main }).returning("id").executeTakeFirstOrThrow()).id;
    await t.t.db.updateTable("messages").set({ draft_id: draftId }).where("id", "=", T.conv!.messages[4]!).execute();
    const res = await get(alice, `/threads/${T.conv!.id}`);
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    const body = res.body as { id: string; mailboxId: string; subject: string; folderIds: string[]; messages: Record<string, unknown>[] };
    expect(body).toMatchObject({ id: T.conv!.id, mailboxId: A.main, subject: "Plan for Q4", folderIds: [F.inbox!, F.sent!, F.drafts!].sort() });
    expect(body.messages.map((m) => m.id)).toEqual(T.conv!.messages);
    const [first, second, third] = body.messages;
    expect(first).toMatchObject({
      threadId: T.conv!.id,
      from: { name: "Ana", address: "ana@example.test" },
      to: [{ name: null, address: "to@example.test" }],
      cc: [],
      bcc: [],
      replyTo: [],
      sentAt: new Date(base + day - 1000).toISOString(),
      receivedAt: new Date(base + day).toISOString(),
      seen: true,
      draft: false,
      draftId: null,
      isSelf: false,
      ownCopy: false,
      bodyState: "pending",
      hasRemoteImages: true,
    });
    expect((first!.attachments as { filename: string | null }[]).map((a) => a.filename)).toEqual([null, "b.pdf"]);
    expect((first!.attachments as unknown[])[0]).toMatchObject({ mime: "image/png", size: 20, inline: true, contentId: "logo@x" });
    // Signed URLs (TASK-031-3): download for every part, preview only for types served inline (not PDF).
    const [png, pdf] = first!.attachments as { id: string; downloadUrl: string; previewUrl: string | null }[];
    const token = (u: string) => new URL(u, "http://x").searchParams.get("t")!;
    expect(caps().verify(token(png!.downloadUrl), "att")).toMatchObject({ attachmentId: png!.id, disposition: "attachment", userId: alice.userId });
    expect(caps().verify(token(png!.previewUrl!), "att")).toMatchObject({ attachmentId: png!.id, disposition: "inline" });
    expect(caps().verify(token(pdf!.downloadUrl), "att")).toMatchObject({ attachmentId: pdf!.id, disposition: "attachment" });
    expect(pdf!.previewUrl).toBeNull();
    // The session preview (TASK-053) is offered by kind: PDF too; the bytes are checked when it is fetched.
    expect((first!.attachments as { previewKind: string | null }[]).map((a) => a.previewKind)).toEqual(["image", "pdf"]);
    expect(second).toMatchObject({ isSelf: true, ownCopy: true, hasRemoteImages: false, attachments: [] }); // in the Sent folder
    // Own by location, not by header: the draft sits in Drafts (own), the received ones are not.
    expect(body.messages.map((m) => m.ownCopy)).toEqual([false, true, false, false, true]);
    expect(third).toMatchObject({ seen: false, from: { name: null, address: "bea@example.test" } });
    // draftId from messages.draft_id (TASK-031-3); null for the others.
    expect(body.messages.map((m) => m.draftId)).toEqual([null, null, null, null, draftId]);
  });

  it("another user's thread, an unknown id and a malformed id", async () => {
    for (const [as, id, status] of [
      [bob, T.conv!.id, 404],
      [alice, T.bob!.id, 404],
      [alice, randomUUID(), 404],
      [alice, "nope", 400],
      [alice, T.conv!.id.toUpperCase(), 400],
    ] as const) {
      expect((await get(as, `/threads/${id}`)).status, `${id}`).toBe(status);
    }
  });
});

describe("GET /api/v1/messages/:id/body", () => {
  let fetched = "";
  const html =
    '<p>Hi</p><img data-dt-src="https://img.example/a.png?x=1&amp;y=2" alt="a" /><img data-dt-src="https://' +
    "x".repeat(2100) +
    '.example/" /><img src="cid:logo@x" /><img src="cid:unknown@x" />';

  beforeAll(async () => {
    fetched = (await thread(A.main, [{ at: 13, bodyState: "fetched", in: [[F.work!]] }])).messages[0]!;
    await t.t.db.insertInto("message_bodies").values({ message_id: fetched, tenant_id: DEFAULT_TENANT_ID, text_body: "Hi", html_body: html, remote_images: 2, truncated: true }).execute();
    await t.t.db.insertInto("attachments").values({ tenant_id: DEFAULT_TENANT_ID, message_id: fetched, part_id: "2", mime: "image/png", size: 5, inline: true, content_id: "logo@x" }).execute();
  });

  const srcs = (h: string) => [...h.matchAll(/<img[^>]*>/g)].map((m) => m[0]);

  it("blocked (default): remote images stay in data-dt-src, cid images point at the signed attachment URL", async () => {
    const res = await get(alice, `/messages/${fetched}/body`);
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    expect(res.body).toMatchObject({ state: "fetched", text: "Hi", remoteImages: 2, truncated: true });
    const tags = srcs(res.body.html as string);
    expect(tags[0]).toBe('<img data-dt-src="https://img.example/a.png?x=1&amp;y=2" alt="a" />');
    expect(tags[1]).toContain("data-dt-src=");
    const att = /src="([^"]+)"/.exec(tags[2]!)![1]!.replace(/&amp;/g, "&");
    const attachmentId = (await t.t.db.selectFrom("attachments").select("id").where("message_id", "=", fetched).executeTakeFirstOrThrow()).id;
    expect(att.startsWith(`/api/v1/attachments/${attachmentId}/content?disposition=inline&t=`)).toBe(true);
    expect(caps().verify(new URL(att, "http://x").searchParams.get("t")!, "att")).toMatchObject({ attachmentId, userId: alice.userId, disposition: "inline" });
    expect(tags[3]).toBe("<img />");
  });

  it("images=shown: remote images get signed proxy URLs bound to the message and URL; an unsignable one stays blocked", async () => {
    const res = await get(alice, `/messages/${fetched}/body?images=shown`);
    const tags = srcs(res.body.html as string);
    const src = /src="([^"]+)"/.exec(tags[0]!)![1]!;
    expect(tags[0]).not.toContain("data-dt-src");
    expect(src.startsWith("/api/v1/img/")).toBe(true);
    expect(caps().verify(src.slice("/api/v1/img/".length), "img")).toMatchObject({ messageId: fetched, url: "https://img.example/a.png?x=1&y=2", userId: alice.userId, tenantId: DEFAULT_TENANT_ID });
    expect(tags[1]).toContain("data-dt-src=");
    expect(tags[1]).not.toContain(" src=");
    expect((await get(alice, `/messages/${fetched}/body?images=all`)).status).toBe(400);
  });

  it("cid images map to inline image parts only, case-insensitively", async () => {
    const m = (await thread(A.main, [{ at: 15, bodyState: "fetched", in: [[F.work!]] }])).messages[0]!;
    await t.t.db
      .insertInto("message_bodies")
      .values({ message_id: m, tenant_id: DEFAULT_TENANT_ID, html_body: '<img src="cid:Logo@X" /><img src="cid:doc@x" />' })
      .execute();
    await t.t.db
      .insertInto("attachments")
      .values([
        { tenant_id: DEFAULT_TENANT_ID, message_id: m, part_id: "2", mime: "image/png", size: 5, inline: true, content_id: "logo@x" },
        { tenant_id: DEFAULT_TENANT_ID, message_id: m, part_id: "3", mime: "application/pdf", size: 5, inline: false, content_id: "doc@x" },
      ])
      .execute();
    const tags = srcs((await get(alice, `/messages/${m}/body`)).body.html as string);
    expect(tags[0]).toMatch(/^<img src="\/api\/v1\/attachments\/[0-9a-f-]{36}\/content\?disposition=inline&amp;t=/);
    expect(tags[1]).toBe("<img />");
  });

  it("without the vault key every image stays blocked (no src at all)", async () => {
    noVault ??= await createIntApp([], { overrides: [[VAULT, { get: () => { throw new Error("no key"); } }]] });
    // Same rows in the other app's database.
    const mb = await createTestMailbox(noVault.t.db);
    const who = { tenantId: DEFAULT_TENANT_ID, userId: (await noVault.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id };
    const th = await noVault.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, last_message_at: new Date() }).returning("id").executeTakeFirstOrThrow();
    const m = await noVault.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, identity_key: "m:x", received_at: new Date(), size: 1, body_state: "fetched", thread_id: th.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    await noVault.t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: DEFAULT_TENANT_ID, html_body: html, remote_images: 2 }).execute();
    await noVault.t.db.insertInto("attachments").values({ tenant_id: DEFAULT_TENANT_ID, message_id: m.id, part_id: "2", mime: "image/png", size: 5, inline: true, content_id: "logo@x" }).execute();
    const res = await get(who, `/messages/${m.id}/body?images=shown`, noVault);
    expect(res.status).toBe(200);
    expect(res.body.html as string).not.toMatch(/ src=/);
    expect(srcs(res.body.html as string)[0]).toContain("data-dt-src=");
  });

  it("pending: records the lazy fetch request once and answers pending; failed answers failed", async () => {
    const pending = T.conv!.messages[1]!;
    const res = await get(alice, `/messages/${pending}/body`);
    expect(res.body).toEqual({ state: "pending", text: null, html: null, remoteImages: 0, truncated: false });
    const first = await t.t.db.selectFrom("messages").select("body_requested_at").where("id", "=", pending).executeTakeFirstOrThrow();
    expect(first.body_requested_at).toBeInstanceOf(Date);
    await get(alice, `/messages/${pending}/body`);
    const again = await t.t.db.selectFrom("messages").select("body_requested_at").where("id", "=", pending).executeTakeFirstOrThrow();
    expect(again.body_requested_at).toEqual(first.body_requested_at);
    const failed = (await thread(A.main, [{ at: 14, bodyState: "failed", in: [[F.work!]] }])).messages[0]!;
    expect((await get(alice, `/messages/${failed}/body`)).body).toMatchObject({ state: "failed", html: null });
    expect((await t.t.db.selectFrom("messages").select("body_requested_at").where("id", "=", failed).executeTakeFirstOrThrow()).body_requested_at).toBeNull();
  });

  it("another user's message is 404 and records no request; malformed id 400", async () => {
    const res = await get(bob, `/messages/${T.conv!.messages[2]}/body`);
    expect(res.status).toBe(404);
    expect((await t.t.db.selectFrom("messages").select("body_requested_at").where("id", "=", T.conv!.messages[2]!).executeTakeFirstOrThrow()).body_requested_at).toBeNull();
    expect((await get(bob, `/messages/${fetched}/body`)).status).toBe(404);
    expect((await get(alice, `/messages/${randomUUID()}/body`)).status).toBe(404);
    expect((await get(alice, "/messages/x/body")).status).toBe(400);
  });

  it("every endpoint answers 401 without a principal", async () => {
    for (const path of ["/threads", `/threads/${T.conv!.id}`, `/messages/${fetched}/body`]) {
      const res = await get(null, path);
      expect(res.status, path).toBe(401);
      expect(res.body.error?.code).toBe("unauthenticated");
    }
  });
});
