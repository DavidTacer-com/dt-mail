import { sql, type Database, type Kysely, type MailAddress } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import type { CapabilityUrls } from "../capability/capability-urls.js";
import { INLINE_SAFE, safeMime } from "../media/attachments.controller.js";
import { declaredPreviewKind } from "../media/preview-type.js";
import { ApiException } from "../common/errors.js";
import type { AddrDto, AttachmentMetaDto, MessageMetaDto, ParticipantDto, ThreadListQueryDto, ThreadSummaryDto, ThreadView } from "./mail.dto.js";
import { cursorField, decodeCursor } from "../common/cursor.js";
import { toPage, type Page } from "../common/page.js";
import { UNSUBSCRIBE_COLUMNS, unsubscribeOf } from "../unsubscribe/offer.js";

// Read queries of the thread and message endpoints (TASK-031). Every query is scoped by the caller's tenant and the
// mailboxes of the caller (`mailboxes.user_id`); an id of anyone else is "not found", never "forbidden".

export interface Scope {
  /** The caller's mailboxes (ids). */
  mailboxIds: string[];
  /** The caller's own addresses, lower case (isSelf). */
  self: Set<string>;
  /** Each mailbox's domain (`domainOf`), for the domain scope (ADR-049). */
  domains: Map<string, string>;
}

export async function scopeOf(db: Kysely<Database>, p: Principal): Promise<Scope> {
  // A mailbox being removed (TASK-023-2) is gone for its user at once, while the worker purges its rows.
  const rows = await db.selectFrom("mailboxes").select(["id", "address"]).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("status", "<>", "removing").execute();
  return { mailboxIds: rows.map((r) => r.id), self: new Set(rows.map((r) => r.address.toLowerCase())), domains: new Map(rows.map((r) => [r.id, domainOf(r.address)])) };
}

/** The domain of an address: after the last `@`, trimmed, lower case (the web's grouping rule, TASK-033-3). */
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase();

/**
 * The mailboxes a list request covers (ADR-049): one (`mailboxId`), every one of the caller's mailboxes whose address
 * is in `domain` (a domain group), or all of them. Only the caller's own mailboxes are ever returned: a foreign or
 * unknown mailbox, and a domain none of the caller's mailboxes has, are 404 (whoever else has mailboxes there).
 * Both parameters together are 400.
 */
export function scopeMailboxes(scope: Scope, q: { mailboxId?: string | undefined; domain?: string | undefined }): string[] {
  if (q.mailboxId && q.domain !== undefined) throw new ApiException("validation_failed", "mailboxId and domain cannot be combined", [{ field: "domain", issue: "not_allowed" }]);
  if (q.mailboxId) {
    if (!scope.mailboxIds.includes(q.mailboxId)) throw notFound("Mailbox");
    return [q.mailboxId];
  }
  if (q.domain !== undefined) {
    const want = q.domain.trim().toLowerCase();
    const ids = scope.mailboxIds.filter((id) => scope.domains.get(id) === want);
    if (!ids.length) throw notFound("Mailbox");
    return ids;
  }
  return scope.mailboxIds;
}

export const notFound = (what: string) => new ApiException("not_found", `${what} not found`);

const addr = (a: MailAddress): AddrDto => ({ name: a.name ? a.name : null, address: a.address });

/** Folders of these mailboxes that are listed on the server (missing ones are ignored by every reader). */
async function liveFolders(db: Kysely<Database>, tenantId: string, mailboxIds: string[]) {
  return db
    .selectFrom("folders")
    .select(["id", "mailbox_id", "special_use"])
    .where("tenant_id", "=", tenantId)
    .where("mailbox_id", "in", mailboxIds)
    .where("missing_since", "is", null)
    .execute();
}

/**
 * A draft copy (`messages m`) whose send the user scheduled (TASK-065, ADR-083): until it goes out it is listed in
 * Načrtovano only, not in Osnutki, its count or its conversation. Uses the partial index `outbox_draft_active`.
 */
export const scheduledCopy = sql<boolean>`(m.draft_id is not null and exists (select 1 from outbox o where o.draft_id = m.draft_id and o.scheduled and o.state in ('scheduled', 'sending')))`;

/**
 * The location condition of a view, as SQL over `message_locations l`: a thread is in the view when one of its
 * messages has a matching location. null = the view is empty for these mailboxes (no such folder).
 */
export async function viewCondition(db: Kysely<Database>, tenantId: string, mailboxIds: string[], view: ThreadView, folderId?: string) {
  if (view === "folder") return sql<boolean>`l.folder_id = ${folderId!}::uuid`;
  const folders = await liveFolders(db, tenantId, mailboxIds);
  const role = (r: string) => folders.filter((f) => f.special_use === r).map((f) => f.id);
  const usable = folders.filter((f) => f.special_use !== "trash" && f.special_use !== "junk").map((f) => f.id);
  if (view === "starred") return usable.length ? sql<boolean>`l.flagged and l.folder_id = any(${usable}::uuid[])` : null;
  // Snoozed (TASK-059): wherever the conversation is, except Trash and Junk (the snooze filter is the list's own).
  if (view === "snoozed") return usable.length ? sql<boolean>`l.folder_id = any(${usable}::uuid[])` : null;
  if (view === "drafts") {
    const drafts = role("drafts");
    if (!drafts.length && !usable.length) return null;
    return sql<boolean>`(l.folder_id = any(${drafts}::uuid[]) or (l.draft and l.folder_id = any(${usable}::uuid[]))) and not ${scheduledCopy}`;
  }
  const ids = role(view);
  return ids.length ? sql<boolean>`l.folder_id = any(${ids}::uuid[])` : null;
}

interface ThreadRow {
  id: string;
  mailbox_id: string;
  snippet: string | null;
  last_message_at: Date | null;
  message_count: number;
  unread_count: number;
  flagged: boolean;
  has_attachments: boolean;
  snoozed_until: Date | null;
}

interface Extras {
  id: string;
  subject: string | null;
  draft_count: number;
  folder_ids: string[];
  participants: MailAddress[];
  woke_at: Date | null;
}

/**
 * Per-thread columns that are not stored on `threads`: first subject, draft count, folders, senders in thread order.
 * Every subquery also requires the message (and folder) to be in the thread's own mailbox: the schema does not tie
 * `messages.thread_id` to a thread of the same mailbox, so a corrupt row must not leak another user's mail (review).
 */
async function extrasOf(db: Kysely<Database>, threadIds: string[]): Promise<Map<string, Extras>> {
  if (!threadIds.length) return new Map();
  const rows = await sql<Extras>`
    select t.id,
      (select m.subject from messages m where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.tenant_id = t.tenant_id order by m.received_at, m.id limit 1) as subject,
      (select count(*)::int from messages m where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.tenant_id = t.tenant_id and m.draft and not ${scheduledCopy}) as draft_count,
      (select coalesce(array_agg(distinct l.folder_id::text), '{}'::text[])
         from messages m join message_locations l on l.message_id = m.id join folders f on f.id = l.folder_id
         where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.tenant_id = t.tenant_id
           and f.mailbox_id = t.mailbox_id and f.missing_since is null) as folder_ids,
      (select coalesce(jsonb_agg(p.addr order by p.at, p.mid, p.n), '[]'::jsonb) from (
         select addr, at, mid, n from (
           select distinct on (lower(e.addr->>'address')) e.addr as addr, m.received_at as at, m.id as mid, e.n
           from messages m, jsonb_array_elements(m.from_addrs) with ordinality as e(addr, n)
           where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.tenant_id = t.tenant_id
           order by lower(e.addr->>'address'), m.received_at, m.id, e.n
         ) d order by at, mid, n limit 4) p) as participants,
      -- The wake time only while it still explains the position (TASK-075): the Inbox sorts by greatest(last_message_at,
      -- woke_at), so exactly while woke_at is the later one, the thread is not snoozed again and it is still in the Inbox.
      case when t.snoozed_until is null and t.woke_at is not null and t.woke_at > t.last_message_at and exists (
        select 1 from messages m join message_locations l on l.message_id = m.id join folders f on f.id = l.folder_id
        where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.tenant_id = t.tenant_id
          and f.mailbox_id = t.mailbox_id and f.special_use = 'inbox' and f.missing_since is null) then t.woke_at end as woke_at
    from threads t where t.id = any(${threadIds}::uuid[])`.execute(db);
  return new Map(rows.rows.map((r) => [r.id, r]));
}

export async function summaries(db: Kysely<Database>, scope: Scope, threads: ThreadRow[]): Promise<ThreadSummaryDto[]> {
  const extras = await extrasOf(
    db,
    threads.map((t) => t.id),
  );
  return threads.map((t) => {
    const x = extras.get(t.id);
    const participants: ParticipantDto[] = (x?.participants ?? []).map((a) => ({ ...addr(a), isSelf: scope.self.has(a.address.toLowerCase()) }));
    return {
      id: t.id,
      mailboxId: t.mailbox_id,
      subject: x?.subject ?? null,
      snippet: t.snippet,
      lastMessageAt: (t.last_message_at ?? new Date(0)).toISOString(),
      messageCount: t.message_count,
      unreadCount: t.unread_count,
      draftCount: x?.draft_count ?? 0,
      flagged: t.flagged,
      hasAttachments: t.has_attachments,
      participants,
      folderIds: [...(x?.folder_ids ?? [])].sort(),
      snoozedUntil: t.snoozed_until?.toISOString() ?? null,
      wokeAt: x?.woke_at?.toISOString() ?? null,
    };
  });
}

export const THREAD_COLUMNS = ["t.id", "t.mailbox_id", "t.snippet", "t.last_message_at", "t.message_count", "t.unread_count", "t.flagged", "t.has_attachments", "t.snoozed_until"] as const;

/** A thread of the caller, or 404. */
export async function threadOf(db: Kysely<Database>, p: Principal, scope: Scope, id: string): Promise<ThreadRow> {
  if (!scope.mailboxIds.length) throw notFound("Thread");
  const row = await db
    .selectFrom("threads as t")
    .select([...THREAD_COLUMNS])
    .where("t.id", "=", id)
    .where("t.tenant_id", "=", p.tenantId)
    .where("t.mailbox_id", "in", scope.mailboxIds)
    .executeTakeFirst();
  if (!row) throw notFound("Thread");
  return row;
}

/** Message metadata of the given messages (all of one mailbox of the caller), oldest first. */
export async function messageMetas(
  db: Kysely<Database>,
  p: Principal,
  scope: Scope,
  where: { threadId: string; mailboxId: string } | { messageIds: string[] },
  caps: CapabilityUrls,
): Promise<MessageMetaDto[]> {
  /** null instead of a throw: without the vault key there are no URLs (`CapabilityUnavailableError`). */
  const sign = (id: string, disposition: "inline" | "attachment") => {
    try {
      return caps.signAttachmentUrl(p, id, disposition);
    } catch {
      return null;
    }
  };
  if (!scope.mailboxIds.length || ("messageIds" in where && !where.messageIds.length)) return [];
  let q = db
    .selectFrom("messages as m")
    .leftJoin("message_bodies as b", "b.message_id", "m.id")
    .select([
      "m.id",
      "m.thread_id",
      "m.from_addrs",
      "m.to_addrs",
      "m.cc_addrs",
      "m.bcc_addrs",
      "m.reply_to_addrs",
      "m.sent_at",
      "m.received_at",
      "m.seen",
      "m.flagged",
      "m.answered",
      "m.draft",
      "m.snippet",
      "m.body_state",
      "m.draft_id",
      "b.remote_images",
      ...UNSUBSCRIBE_COLUMNS,
      // Own by location, never by header (TASK-050): a copy in this mailbox's Sent or Drafts folder. The From address is
      // whatever the sender wrote, so a received message that merely claims an own address is not "own".
      sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id where l.message_id = m.id and f.special_use in ('sent', 'drafts'))`.as("own_copy"),
    ])
    .where("m.tenant_id", "=", p.tenantId)
    .where("m.mailbox_id", "in", scope.mailboxIds)
    .where("m.thread_id", "is not", null);
  // A thread's messages are those of its own mailbox only; a scheduled send's draft is not shown until it goes (ADR-083).
  q = "threadId" in where ? q.where("m.thread_id", "=", where.threadId).where("m.mailbox_id", "=", where.mailboxId).where(sql<boolean>`not ${scheduledCopy}`) : q.where("m.id", "in", where.messageIds);
  const rows = await q.orderBy("m.received_at").orderBy("m.id").execute();
  const attachments = new Map<string, AttachmentMetaDto[]>();
  if (rows.length) {
    const atts = await db
      .selectFrom("attachments")
      .select(["id", "message_id", "filename", "mime", "size", "inline", "content_id"])
      .where("tenant_id", "=", p.tenantId)
      .where(
        "message_id",
        "in",
        rows.map((r) => r.id),
      )
      .orderBy("message_id")
      .orderBy(sql`string_to_array(part_id, '.')::int[]`)
      .execute();
    for (const a of atts) {
      const list = attachments.get(a.message_id) ?? [];
      list.push({
        id: a.id,
        filename: a.filename,
        mime: a.mime,
        size: Number(a.size),
        inline: a.inline,
        contentId: a.content_id,
        downloadUrl: sign(a.id, "attachment"),
        // Same predicate as the content endpoint, which serves anything else as a download.
        previewUrl: INLINE_SAFE.has(safeMime(a.mime)) ? sign(a.id, "inline") : null,
        previewKind: declaredPreviewKind(safeMime(a.mime), a.filename, Number(a.size)),
      });
      attachments.set(a.message_id, list);
    }
  }
  return rows.map((m) => {
    const from = m.from_addrs[0];
    return {
      id: m.id,
      threadId: m.thread_id!,
      from: from ? addr(from) : null,
      to: m.to_addrs.map(addr),
      cc: m.cc_addrs.map(addr),
      bcc: m.bcc_addrs.map(addr),
      replyTo: m.reply_to_addrs.map(addr),
      sentAt: m.sent_at?.toISOString() ?? null,
      receivedAt: m.received_at.toISOString(),
      seen: m.seen,
      flagged: m.flagged,
      answered: m.answered,
      draft: m.draft,
      draftId: m.draft_id,
      isSelf: from ? scope.self.has(from.address.toLowerCase()) : false,
      ownCopy: m.own_copy === true,
      unsubscribe: unsubscribeOf({ ...m, own_copy: m.own_copy === true }),
      snippet: m.snippet,
      bodyState: m.body_state,
      hasRemoteImages: (m.remote_images ?? 0) > 0,
      attachments: attachments.get(m.id) ?? [],
    };
  });
}

/** Subject (first message) and folders of one thread. */
export async function threadExtras(db: Kysely<Database>, threadId: string): Promise<{ subject: string | null; folderIds: string[]; wokeAt: string | null }> {
  const x = (await extrasOf(db, [threadId])).get(threadId);
  return { subject: x?.subject ?? null, folderIds: [...(x?.folder_ids ?? [])].sort(), wokeAt: x?.woke_at?.toISOString() ?? null };
}

/** Summaries of the given threads of the caller (newest first), for action responses. */
export async function summariesByIds(db: Kysely<Database>, p: Principal, scope: Scope, threadIds: string[]): Promise<ThreadSummaryDto[]> {
  if (!threadIds.length || !scope.mailboxIds.length) return [];
  const rows = await db
    .selectFrom("threads as t")
    .select([...THREAD_COLUMNS])
    .where("t.tenant_id", "=", p.tenantId)
    .where("t.mailbox_id", "in", scope.mailboxIds)
    .where("t.id", "in", threadIds)
    .orderBy("t.last_message_at", "desc")
    .orderBy("t.id", "desc")
    .execute();
  return summaries(db, scope, rows);
}

const THREAD_CURSOR = { lastMessageAt: cursorField.timestamp, id: cursorField.uuid } as const;

/** What selects a view's threads: the list's filters without paging (`GET /threads`, its count, actions on a whole view). */
export type ViewQuery = Pick<ThreadListQueryDto, "view" | "mailboxId" | "domain" | "folderId" | "unread">;

/**
 * The caller's mailboxes a view covers and its location condition (`viewCondition`), as `GET /threads` resolves them;
 * null when the view is empty for them. 400 for folderId without view=folder or the reverse; 404 for a mailbox, domain
 * or folder that is not the caller's.
 */
export async function viewScope(db: Kysely<Database>, p: Principal, q: ViewQuery): Promise<{ scope: Scope; mailboxIds: string[]; inView: NonNullable<Awaited<ReturnType<typeof viewCondition>>> } | null> {
  if (q.view === "folder" && !q.folderId) throw new ApiException("validation_failed", "folderId is required for view=folder", [{ field: "folderId", issue: "required" }]);
  if (q.view !== "folder" && q.folderId) throw new ApiException("validation_failed", "folderId is only allowed with view=folder", [{ field: "folderId", issue: "not_allowed" }]);
  const scope = await scopeOf(db, p);
  let mailboxIds = scopeMailboxes(scope, q);
  if (q.folderId) {
    const folder = mailboxIds.length
      ? await db
          .selectFrom("folders")
          .select("mailbox_id")
          .where("id", "=", q.folderId)
          .where("tenant_id", "=", p.tenantId)
          .where("mailbox_id", "in", mailboxIds)
          .where("missing_since", "is", null)
          .executeTakeFirst()
      : undefined;
    if (!folder) throw notFound("Folder");
    mailboxIds = [folder.mailbox_id];
  }
  if (!mailboxIds.length) return null;
  const inView = await viewCondition(db, p.tenantId, mailboxIds, q.view, q.folderId);
  return inView ? { scope, mailboxIds, inView } : null;
}

/**
 * How many threads a view lists (`GET /threads/count`, TASK-045): all of them and those with unread mail, over the same
 * filters as the list. `asOf` is the server's time of the count, the cutoff a later action on the whole view takes.
 */
export async function countThreads(db: Kysely<Database>, p: Principal, q: ViewQuery): Promise<{ threads: number; unreadThreads: number; asOf: string }> {
  const asOf = (await sql<{ now: string }>`select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as now`.execute(db)).rows[0]!.now;
  const resolved = await viewScope(db, p, q);
  if (!resolved) return { threads: 0, unreadThreads: 0, asOf };
  const { mailboxIds, inView } = resolved;
  // Driven by the view's locations like the action on the whole view (a per-thread EXISTS planned as a nested loop on
  // fresh statistics took seconds for 10 000 threads).
  const unread = q.unread === true ? sql`and t.unread_count > 0` : q.unread === false ? sql`and t.unread_count = 0` : sql``;
  const snooze = snoozeFilter(q.view);
  const row = (
    await sql<{ threads: number; unread: number }>`
      select count(*)::int as threads, (count(*) filter (where t.unread_count > 0))::int as unread from threads t
      where t.id in (
        select m.thread_id from message_locations l join messages m on m.id = l.message_id
        where m.tenant_id = ${p.tenantId} and m.mailbox_id = any(${mailboxIds}::uuid[]) and ${inView}
      ) and t.tenant_id = ${p.tenantId} and t.mailbox_id = any(${mailboxIds}::uuid[]) and t.last_message_at is not null ${unread} ${snooze}`.execute(db)
  ).rows[0]!;
  return { threads: row.threads, unreadThreads: row.unread, asOf };
}

/** The Inbox leaves out snoozed threads; the Snoozed view has only them (TASK-059, ADR-078). Other views ignore snooze. */
const snoozeFilter = (view: ThreadView) => (view === "inbox" ? sql`and t.snoozed_until is null` : view === "snoozed" ? sql`and t.snoozed_until is not null` : sql``);

const SNOOZE_CURSOR = { snoozedUntil: cursorField.timestamp, id: cursorField.uuid } as const;

/**
 * One page of the caller's threads in a view (`GET /threads`, and the MCP tool `list_threads`, TASK-042). Scoped to the
 * caller's mailboxes; a foreign mailbox or folder is 404.
 */
export async function listThreads(db: Kysely<Database>, p: Principal, q: ThreadListQueryDto): Promise<Page<ThreadSummaryDto>> {
    if (q.view === "snoozed") return listSnoozed(db, p, q);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor, THREAD_CURSOR);
    const resolved = await viewScope(db, p, q);
    if (!resolved) return { items: [], nextCursor: null };
    const { scope, mailboxIds, inView } = resolved;

    // Sort time (ADR-063): the newest non-draft message (`last_message_at`); in Drafts the newest draft, so a draft saved
    // just now is on top there while the folder views keep the thread where its mail is.
    // In the Inbox a woken snoozed thread sorts by its wake time until newer mail (TASK-059: back on top, served by the
    // index threads_mailbox_inbox_list); the Unread view keeps its partial index and the plain time.
    const at =
      q.view === "drafts"
        ? sql<Date>`coalesce(t.last_draft_at, t.last_message_at)`
        : q.view === "inbox" && q.unread !== true
          ? sql<Date>`greatest(t.last_message_at, t.woke_at)`
          : sql<Date>`t.last_message_at`;
    // One keyset query per mailbox (each walks threads_mailbox_list in order), merged here: `mailbox_id in (…)` would
    // sort every thread of the user on each page (review round 1). Users have a handful of mailboxes.
    const perMailbox = await Promise.all(
      mailboxIds.map((mailboxId) => {
        let query = db
          .selectFrom("threads as t")
          .select([...THREAD_COLUMNS.filter((c) => c !== "t.last_message_at"), at.as("last_message_at")])
          .where("t.tenant_id", "=", p.tenantId)
          .where("t.mailbox_id", "=", mailboxId)
          .where("t.last_message_at", "is not", null)
          .where(
            sql<boolean>`exists (select 1 from messages m join message_locations l on l.message_id = m.id
              where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and ${inView})`,
          );
        if (q.unread === true) query = query.where("t.unread_count", ">", 0);
        if (q.unread === false) query = query.where("t.unread_count", "=", 0);
        if (q.view === "inbox") query = query.where("t.snoozed_until", "is", null);
        if (after) query = query.where(sql<boolean>`(${at}, t.id) < (${String(after.lastMessageAt)}::timestamptz, ${String(after.id)}::uuid)`);
        return query
          .orderBy(at, "desc")
          .orderBy("t.id", "desc")
          .limit(q.limit + 1)
          .execute();
      }),
    );
    const rows = perMailbox
      .flat()
      .sort((a, b) => b.last_message_at!.getTime() - a.last_message_at!.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(0, q.limit + 1);
    const page = toPage(
      rows,
      q.limit,
      (r) => ({ lastMessageAt: r.last_message_at!.toISOString(), id: r.id }),
      (r) => r,
    );
    return { items: await summaries(db, scope, page.items), nextCursor: page.nextCursor };
}

/**
 * The Snoozed view (TASK-059): the caller's snoozed threads in scope that still have mail outside Trash and Junk,
 * soonest wake first (`snoozedUntil` asc, `id` asc; few rows, served by `threads_snoozed`). `lastMessageAt` stays the
 * thread's own time; the wake time is `snoozedUntil`.
 */
async function listSnoozed(db: Kysely<Database>, p: Principal, q: ThreadListQueryDto): Promise<Page<ThreadSummaryDto>> {
  const after = q.cursor === undefined ? null : decodeCursor(q.cursor, SNOOZE_CURSOR);
  const resolved = await viewScope(db, p, q);
  if (!resolved) return { items: [], nextCursor: null };
  const { scope, mailboxIds, inView } = resolved;
  let query = db
    .selectFrom("threads as t")
    .select([...THREAD_COLUMNS])
    .where("t.tenant_id", "=", p.tenantId)
    .where("t.mailbox_id", "in", mailboxIds)
    .where("t.snoozed_until", "is not", null)
    .where("t.last_message_at", "is not", null)
    .where(sql<boolean>`exists (select 1 from messages m join message_locations l on l.message_id = m.id where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and ${inView})`);
  if (q.unread === true) query = query.where("t.unread_count", ">", 0);
  if (q.unread === false) query = query.where("t.unread_count", "=", 0);
  if (after) query = query.where(sql<boolean>`(t.snoozed_until, t.id) > (${String(after.snoozedUntil)}::timestamptz, ${String(after.id)}::uuid)`);
  const rows = await query.orderBy("t.snoozed_until", "asc").orderBy("t.id", "asc").limit(q.limit + 1).execute();
  const page = toPage(
    rows,
    q.limit,
    (r) => ({ snoozedUntil: r.snoozed_until!.toISOString(), id: r.id }),
    (r) => r,
  );
  return { items: await summaries(db, scope, page.items), nextCursor: page.nextCursor };
}
