import type { Database, Kysely, MailAddress } from "@dt-mail/db";
import { messageText } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import type { ThreadSummaryDto } from "../mail/mail.dto.js";
import { listThreads, notFound, scopeOf, summaries, type Scope } from "../mail/mail.queries.js";
import { parseSearchQuery } from "../search/query.js";
import { searchThreads } from "../search/search.queries.js";

// Read side of the mail tools shared by the in-app assistant (TASK-029, ADR-062) and the MCP server (TASK-042, ADR-068):
// the same ownership checks and caps, returning plain data. Callers format it (model text blocks, MCP structured
// results). Every function takes the caller and reads only the caller's own, non-removed mailboxes; anything else is
// "not found". Nothing here is logged.

/** Characters of one message and of a whole thread handed out. */
export const MESSAGE_CHARS = 6_000;
export const THREAD_CHARS = 30_000;

/**
 * Newest messages first within the caps: each text cut at `perMessage` (marked " […]"), and messages added from the
 * newest back until `total` is used; returns the kept ones oldest first and how many of the oldest were left out.
 */
export function capNewestFirst<T extends { text: string }>(messages: T[], perMessage = MESSAGE_CHARS, total = THREAD_CHARS): { kept: T[]; omitted: number } {
  let room = total;
  const kept: T[] = [];
  for (const m of [...messages].reverse()) {
    if (room <= 0) break;
    const text = m.text.length > perMessage ? `${m.text.slice(0, perMessage)} […]` : m.text;
    room -= text.length;
    kept.unshift({ ...m, text });
  }
  return { kept, omitted: messages.length - kept.length };
}

const invalid = (field: string, issue: string) => new ApiException("validation_failed", `${field}: ${issue}`, [{ field, issue }]);

/** The caller's scope narrowed to one of their mailboxes, or all of them; a foreign mailbox is 404. */
export async function toolScope(db: Kysely<Database>, p: Principal, mailboxId?: string): Promise<{ scope: Scope; mailboxIds: string[] }> {
  const scope = await scopeOf(db, p);
  if (mailboxId === undefined) return { scope, mailboxIds: scope.mailboxIds };
  if (!scope.mailboxIds.includes(mailboxId)) throw notFound("Mailbox");
  return { scope, mailboxIds: [mailboxId] };
}

export async function searchMail(db: Kysely<Database>, p: Principal, o: { query: string; limit: number; mailboxId?: string; timeZone: string }): Promise<ThreadSummaryDto[]> {
  const { scope, mailboxIds } = await toolScope(db, p, o.mailboxId);
  const rows = await searchThreads(db, { tenantId: p.tenantId, mailboxIds, terms: parseSearchQuery(o.query), timeZone: o.timeZone, take: o.limit });
  return summaries(db, scope, rows);
}

export const LIST_FOLDERS = ["inbox", "sent", "drafts", "archive", "starred", "unread", "trash", "junk"] as const;
export type ListFolder = (typeof LIST_FOLDERS)[number];

/** A page of threads in a view or one folder (by id), as `GET /threads`. */
export async function listThreadsIn(
  db: Kysely<Database>,
  p: Principal,
  o: { folder: ListFolder | { folderId: string }; mailboxId?: string; limit: number; cursor?: string },
): Promise<{ items: ThreadSummaryDto[]; nextCursor: string | null }> {
  const base = { limit: o.limit, ...(o.mailboxId ? { mailboxId: o.mailboxId } : {}), ...(o.cursor ? { cursor: o.cursor } : {}) };
  if (typeof o.folder === "object") return listThreads(db, p, { ...base, view: "folder", folderId: o.folder.folderId });
  if (o.folder === "unread") return listThreads(db, p, { ...base, view: "inbox", unread: true });
  return listThreads(db, p, { ...base, view: o.folder });
}

export async function listMailboxes(db: Kysely<Database>, p: Principal) {
  const rows = await db
    .selectFrom("mailboxes")
    .select(["id", "address", "display_name", "is_primary", "status"])
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .where("status", "<>", "removing")
    .orderBy("is_primary", "desc")
    .orderBy("address")
    .execute();
  return rows.map((r) => ({ id: r.id, address: r.address, name: r.display_name, primary: r.is_primary, paused: r.status === "auth_failed" }));
}

export async function listFolders(db: Kysely<Database>, p: Principal, mailboxId?: string) {
  const { mailboxIds } = await toolScope(db, p, mailboxId);
  if (!mailboxIds.length) return [];
  const rows = await db
    .selectFrom("folders as f")
    .select(["f.id", "f.mailbox_id", "f.path", "f.special_use"])
    .select((eb) =>
      eb
        .selectFrom("message_locations as l")
        .innerJoin("messages as m", "m.id", "l.message_id")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("l.folder_id", "=", "f.id")
        .where("m.seen", "=", false)
        .as("unread"),
    )
    .where("f.tenant_id", "=", p.tenantId)
    .where("f.mailbox_id", "in", mailboxIds)
    .where("f.missing_since", "is", null)
    .where("f.selectable", "=", true)
    .orderBy("f.mailbox_id")
    .orderBy("f.path")
    .execute();
  return rows.map((f) => ({ id: f.id, mailboxId: f.mailbox_id, path: f.path, role: f.special_use, unread: Number(f.unread ?? 0) }));
}

const addr = (a: MailAddress) => ({ name: a.name || null, address: a.address });

/** One thread with its messages (drafts marked), oldest first, within the caps. */
export async function readThread(db: Kysely<Database>, p: Principal, threadId: string) {
  const scope = await scopeOf(db, p);
  const thread = scope.mailboxIds.length
    ? await db.selectFrom("threads").select(["id", "mailbox_id"]).where("id", "=", threadId).where("tenant_id", "=", p.tenantId).where("mailbox_id", "in", scope.mailboxIds).executeTakeFirst()
    : undefined;
  if (!thread) throw notFound("Thread");
  const rows = await db
    .selectFrom("messages as m")
    .leftJoin("message_bodies as b", "b.message_id", "m.id")
    .select(["m.id", "m.subject", "m.from_addrs", "m.to_addrs", "m.cc_addrs", "m.sent_at", "m.received_at", "m.draft", "m.seen", "m.snippet", "b.text_body", "b.html_body"])
    .where("m.tenant_id", "=", p.tenantId)
    .where("m.mailbox_id", "=", thread.mailbox_id)
    .where("m.thread_id", "=", thread.id)
    .orderBy("m.received_at")
    .orderBy("m.id")
    .execute();
  const attachments = rows.length
    ? await db
        .selectFrom("attachments")
        .select(["message_id", "filename", "mime", "size"])
        .where("tenant_id", "=", p.tenantId)
        .where("message_id", "in", rows.map((r) => r.id))
        .where("inline", "=", false)
        .execute()
    : [];
  const messages = rows.map((m) => ({
    id: m.id,
    from: m.from_addrs[0] ? { ...addr(m.from_addrs[0]), isSelf: scope.self.has(m.from_addrs[0].address.toLowerCase()) } : null,
    to: m.to_addrs.map(addr),
    cc: m.cc_addrs.map(addr),
    date: (m.sent_at ?? m.received_at).toISOString(),
    draft: m.draft,
    unread: !m.seen,
    text: messageText({ text: m.text_body, html: m.html_body, subject: m.subject }) || m.snippet || "",
    attachments: attachments.filter((a) => a.message_id === m.id).map((a) => ({ filename: a.filename, mime: a.mime, size: Number(a.size) })),
  }));
  const { kept, omitted } = capNewestFirst(messages);
  return { id: thread.id, mailboxId: thread.mailbox_id, subject: rows[0]?.subject ?? null, messageCount: messages.length, omittedOldest: omitted, messages: kept };
}

/** Validation helpers for tool inputs (MCP and assistant), answering `validation_failed`. */
export const check = {
  string(v: unknown, field: string, max: number, min = 0): string {
    if (typeof v !== "string" || v.trim().length < min || v.length > max) throw invalid(field, `a string of ${min}–${max} characters`);
    return v;
  },
  uuid(v: unknown, field: string): string {
    if (typeof v !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) throw invalid(field, "an id from an earlier result");
    return v;
  },
  int(v: unknown, field: string, min: number, max: number, dflt: number): number {
    if (v === undefined) return dflt;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw invalid(field, `an integer ${min}–${max}`);
    return v;
  },
  timeZone(v: unknown): string {
    if (v === undefined) return "UTC";
    if (typeof v !== "string" || v.length > 64) throw invalid("timeZone", "an IANA time zone");
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
    } catch {
      throw invalid("timeZone", "an IANA time zone");
    }
    return v;
  },
};
