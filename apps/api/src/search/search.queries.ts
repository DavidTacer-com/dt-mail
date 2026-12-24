import { sql, type Database, type Kysely, type RawBuilder } from "@dt-mail/db";
import type { ThreadView } from "../mail/mail.dto.js";
import { THREAD_COLUMNS } from "../mail/mail.queries.js";
import { startOfDay, toTsQuery, type SearchFolder, type SearchTerm } from "./query.js";

// The search query (TASK-020, ADR-043): messages matching every term (text through the GIN index of `message_search`,
// operators over `messages` and `message_locations`), their threads newest first in the thread list's keyset order.
// Scoped by tenant and the given mailboxes (the caller's), on threads, messages and the search rows alike.

const ROLE: Record<SearchFolder, string> = { inbox: "inbox", sent: "sent", drafts: "drafts", archive: "archive", trash: "trash", spam: "junk" };

export interface SearchOptions {
  tenantId: string;
  /** The caller's mailboxes to search (already checked). */
  mailboxIds: string[];
  terms: SearchTerm[];
  /** IANA zone of before:/after: dates. */
  timeZone: string;
  /** Rows to return (the caller asks for limit + 1). */
  take: number;
  after?: { lastMessageAt: string; id: string } | null;
  /**
   * Search only in a view (TASK-080), as `viewScope` resolved it for `mailboxIds`: a matching message must have a
   * location the view lists (`condition`, SQL over `message_locations l` and `messages m`), and the thread passes the
   * view's own filters (snooze, `unread`). Replaces the default "not in Trash or Spam". Omitted = all folders.
   */
  view?: { view: ThreadView; condition: RawBuilder<boolean>; unread?: boolean | undefined } | undefined;
}

export type SearchThreadRow = Awaited<ReturnType<typeof searchThreads>>[number];

/** Thread rows of the search, `take` at most; [] when the query has nothing to search for. */
export async function searchThreads(db: Kysely<Database>, o: SearchOptions) {
  if (!o.mailboxIds.length || !o.terms.length) return [];
  let tsquery: string | null = null;
  const text = toTsQuery(o.terms);
  if (text !== null) {
    // Normalised once (lexemes, unaccent); null when no term has a lexeme (punctuation only).
    const row = await sql<{ q: string; n: number }>`select to_tsquery('dt_search', ${text})::text as q, numnode(to_tsquery('dt_search', ${text})) as n`.execute(db);
    if (row.rows[0]!.n > 0) tsquery = row.rows[0]!.q;
  }
  const filters = o.terms.filter((t): t is Exclude<SearchTerm, { kind: "text" }> => t.kind !== "text");
  if (tsquery === null && !filters.length) return [];

  const folders = await db
    .selectFrom("folders")
    .select(["id", "special_use"])
    .where("tenant_id", "=", o.tenantId)
    .where("mailbox_id", "in", o.mailboxIds)
    .where("missing_since", "is", null)
    .execute();
  const ofRole = (role: string) => folders.filter((f) => f.special_use === role).map((f) => f.id);
  const usable = folders.filter((f) => f.special_use !== "trash" && f.special_use !== "junk").map((f) => f.id);
  const inFolders = (ids: string[]) => sql<boolean>`exists (select 1 from message_locations l where l.message_id = m.id and l.folder_id = any(${ids}::uuid[]))`;

  const conditions: RawBuilder<boolean>[] = [];
  for (const t of filters) {
    let c: RawBuilder<boolean>;
    if (t.kind === "has_attachment") c = sql<boolean>`m.has_attachments`;
    else if (t.kind === "unread") c = sql<boolean>`not m.seen`;
    else if (t.kind === "starred") c = sql<boolean>`m.flagged`;
    else if (t.kind === "before") c = sql<boolean>`m.received_at < ${startOfDay(t.date, o.timeZone)}::timestamptz`;
    else if (t.kind === "after") c = sql<boolean>`m.received_at >= ${startOfDay(t.date, o.timeZone)}::timestamptz`;
    else if (t.folder === "drafts") {
      // As the Drafts view: in Drafts, or a draft-flagged copy outside Trash and Spam.
      c = sql<boolean>`exists (select 1 from message_locations l where l.message_id = m.id and (l.folder_id = any(${ofRole("drafts")}::uuid[]) or (l.draft and l.folder_id = any(${usable}::uuid[]))))`;
    } else c = inFolders(ofRole(ROLE[t.folder]));
    conditions.push(t.negated ? sql<boolean>`not (${c})` : c);
  }
  if (o.view) {
    // Only where the open view lists the message (TASK-080); its condition already leaves out what the view does not show.
    conditions.push(sql<boolean>`exists (select 1 from message_locations l where l.message_id = m.id and ${o.view.condition})`);
  } else {
    // Like Gmail, Trash and Spam are searched only when asked for; a message must have a copy in a listed folder.
    const asksTrashOrSpam = filters.some((t) => t.kind === "in" && !t.negated && (t.folder === "trash" || t.folder === "spam"));
    conditions.push(inFolders(asksTrashOrSpam ? folders.map((f) => f.id) : usable));
  }

  const where = sql.join(conditions, sql` and `);
  const matching =
    tsquery === null
      ? sql`select m.thread_id, m.mailbox_id from messages m
          where m.tenant_id = ${o.tenantId} and m.mailbox_id = any(${o.mailboxIds}::uuid[]) and m.thread_id is not null and ${where}`
      : sql`select m.thread_id, m.mailbox_id from message_search s join messages m on m.id = s.message_id
          where s.tsv @@ ${tsquery}::tsquery and s.tenant_id = ${o.tenantId} and s.mailbox_id = any(${o.mailboxIds}::uuid[])
            and m.tenant_id = ${o.tenantId} and m.mailbox_id = s.mailbox_id and m.thread_id is not null and ${where}`;

  const run = (trx: Kysely<Database>) => {
    let query = trx
      .selectFrom("threads as t")
      .select([...THREAD_COLUMNS])
      .where("t.tenant_id", "=", o.tenantId)
      .where("t.mailbox_id", "in", o.mailboxIds)
      .where("t.last_message_at", "is not", null)
      // A thread's messages are those of its own mailbox only (as everywhere in the read endpoints).
      .where(sql<boolean>`(t.id, t.mailbox_id) in (${matching})`);
    // The view's thread filters, as its list (`GET /threads`): the Inbox without snoozed threads, Snoozed only them.
    if (o.view?.view === "inbox") query = query.where("t.snoozed_until", "is", null);
    if (o.view?.view === "snoozed") query = query.where("t.snoozed_until", "is not", null);
    if (o.view?.unread === true) query = query.where("t.unread_count", ">", 0);
    if (o.view?.unread === false) query = query.where("t.unread_count", "=", 0);
    if (o.after) query = query.where(sql<boolean>`(t.last_message_at, t.id) < (${o.after.lastMessageAt}::timestamptz, ${o.after.id}::uuid)`);
    return query.orderBy("t.last_message_at", "desc").orderBy("t.id", "desc").limit(o.take).execute();
  };
  if (tsquery === null) return run(db);
  // The planner does not count detoasting a vector, so for a common word it prefers a scan that evaluates `@@` on every
  // stored vector (343 ms in the load test) over the GIN index, which answers plain terms without reading them. Only
  // for this statement: no sequential scans (a query with nothing indexable, such as only negations, still gets one).
  return db.transaction().execute(async (trx) => {
    await sql`set local enable_seqscan = off`.execute(trx);
    return run(trx);
  });
}
