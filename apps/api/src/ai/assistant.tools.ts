import { randomUUID } from "node:crypto";
import type { Database, Kysely, MailAddress } from "@dt-mail/db";
import { ApiException } from "../common/errors.js";
import type { DraftsService } from "../drafts/drafts.service.js";
import { PLAIN_ADDRESS } from "../drafts/drafts.dto.js";
import { notFound, summaries, THREAD_COLUMNS, type Scope } from "../mail/mail.queries.js";
import { parseSearchQuery } from "../search/query.js";
import { searchThreads } from "../search/search.queries.js";
import { threadMessages } from "./assist.service.js";
import type { AiData, AiTool, AiToolEvent, ToolOutput, ToolScope } from "./prompt.js";

// The assistant's tools (TASK-029, ADR-014/062). Read-only, plus `prepare_draft` (a draft through the drafts service,
// never sent) and `propose_action` (an event for the client's "Potrdi" button, never executed here). Every tool reads
// only the caller's own mailboxes within the turn's scope (one mailbox, a domain or All inboxes), takes the caller
// from the gateway (`bindTools`), and returns mail content as data blocks. Nothing here is logged.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 20;
/** Characters of one message and of a whole thread given to the model. */
export const MESSAGE_CHARS = 6_000;
export const THREAD_CHARS = 30_000;
export const MAX_DRAFTS_PER_TURN = 3;
export const MAX_PROPOSALS_PER_TURN = 5;
export const PROPOSAL_ACTIONS = ["archive", "moveToInbox", "trash", "spam", "star", "unstar", "markRead", "markUnread", "move"] as const;
type ProposalAction = (typeof PROPOSAL_ACTIONS)[number];

export interface TurnScope {
  scope: Scope;
  /** The caller's mailboxes this turn may read (already checked against `scope`). */
  mailboxIds: string[];
  /** IANA zone of before:/after: dates. */
  timeZone: string;
}

const invalid = (message: string) => new ApiException("validation_failed", message);
const str = (v: unknown, field: string, max: number, min = 0): string => {
  if (typeof v !== "string" || v.trim().length < min || v.length > max) throw invalid(`${field} must be a string of ${min}–${max} characters`);
  return v;
};
const uuid = (v: unknown, field: string): string => {
  if (typeof v !== "string" || !UUID.test(v)) throw invalid(`${field} must be an id from an earlier tool result`);
  return v;
};
const who = (a: MailAddress | { name: string | null; address: string } | undefined) => (a ? (a.name?.trim() ? `${a.name.trim()} <${a.address}>` : a.address) : "unknown sender");
const date = (d: Date | string) => new Date(d).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Plain text (blank-line paragraphs) → the composer's HTML: escaped, `<p>` per paragraph, `<br>` per line. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const replySubject = (s: string | null) => (s && /^\s*(re|odg)\s*:/i.test(s) ? s.trim() : `Re: ${s?.trim() ?? ""}`.trim());

export function assistantTools(db: Kysely<Database>, drafts: DraftsService, turn: TurnScope): AiTool<never, ToolOutput>[] {
  const allowed = new Set(turn.mailboxIds);
  let draftsMade = 0;
  let proposals = 0;

  /** A thread of the caller in the turn's mailboxes, or 404 (another user's, or outside the scope). */
  async function ownThread(s: ToolScope, threadId: string) {
    const row = await db.selectFrom("threads").select(["id", "mailbox_id"]).where("id", "=", threadId).where("tenant_id", "=", s.tenantId).where("mailbox_id", "in", turn.mailboxIds).executeTakeFirst();
    if (!row) throw notFound("Thread");
    return row;
  }

  const searchMail: AiTool<{ query?: unknown; limit?: unknown }> = {
    name: "search_mail",
    description: "Search the user's mail. Returns matching threads, newest first: thread id, date, subject, participants and a short snippet.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words, \"phrases\" and operators such as from:, subject:, after:2026-01-31" }, limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT } },
      required: ["query"],
      additionalProperties: false,
    },
    async run(s, input) {
      const query = str(input.query, "query", 500, 1);
      const limit = input.limit === undefined ? SEARCH_LIMIT : Number(input.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) throw invalid(`limit must be 1–${MAX_SEARCH_LIMIT}`);
      const rows = await searchThreads(db, { tenantId: s.tenantId, mailboxIds: turn.mailboxIds, terms: parseSearchQuery(query), timeZone: turn.timeZone, take: limit });
      const found = await summaries(db, turn.scope, rows);
      if (!found.length) return { text: "No threads match." };
      const data: AiData[] = found.map((t, i) => ({
        label: `thread ${i + 1}`,
        text: `Subject: ${t.subject ?? "(no subject)"}\nParticipants: ${t.participants.map((a) => (a.isSelf ? `${who(a)} (the user)` : who(a))).join(", ")}\nSnippet: ${(t.snippet ?? "").slice(0, 200)}`,
      }));
      const ids = found.map((t, i) => `thread ${i + 1}: id ${t.id}, last message ${date(t.lastMessageAt)}, ${t.messageCount} message(s)${t.unreadCount ? ", unread" : ""}`);
      return { text: `${found.length} thread(s) found:\n${ids.join("\n")}\nTheir subjects and snippets follow as data.`, data };
    },
  };

  const getThread: AiTool<{ threadId?: unknown }> = {
    name: "get_thread",
    description: "Read one thread of the user: each message's sender, date and text (quoted history removed), oldest first, with message ids for prepare_draft.",
    inputSchema: { type: "object", properties: { threadId: { type: "string", description: "A thread id from search_mail" } }, required: ["threadId"], additionalProperties: false },
    async run(s, input) {
      const th = await ownThread(s, uuid(input.threadId, "threadId"));
      const { messages } = await threadMessages(db, { tenantId: s.tenantId, userId: s.userId }, th.id);
      const subject = await db.selectFrom("messages").select("subject").where("thread_id", "=", th.id).where("mailbox_id", "=", th.mailbox_id).orderBy("received_at").orderBy("id").executeTakeFirst();
      // Newest first within the cap: the newest messages matter most.
      let room = THREAD_CHARS;
      const kept: typeof messages = [];
      for (const m of [...messages].reverse()) {
        if (room <= 0) break;
        const text = m.text.length > MESSAGE_CHARS ? `${m.text.slice(0, MESSAGE_CHARS)} […]` : m.text;
        room -= text.length;
        kept.unshift({ ...m, text });
      }
      const omitted = messages.length - kept.length;
      const data: AiData[] = [
        { label: "subject", text: subject?.subject ?? "(no subject)" },
        ...kept.map((m, i) => ({ label: `message ${i + 1}`, text: `From: ${m.from}${m.self ? " (the user)" : ""}\nDate: ${date(m.date)}\n\n${m.text || "(no text)"}` })),
      ];
      const first = messages[0];
      const events: AiToolEvent[] = [{ type: "source", threadId: th.id, mailboxId: th.mailbox_id, subject: subject?.subject ?? null, from: first ? first.from : null, date: messages.at(-1)?.date.toISOString() ?? null }];
      const ids = kept.map((m, i) => `message ${i + 1}: id ${m.id}`).join("\n");
      return { text: `Thread ${th.id}, ${messages.length} message(s)${omitted ? `; the ${omitted} oldest are left out` : ""}.\n${ids}`, data, events };
    },
  };

  const listMailboxes: AiTool<Record<string, never>> = {
    name: "list_mailboxes",
    description: "The user's mailboxes in the current view: id, address, sender name, and which one is primary.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(s) {
      const rows = await db.selectFrom("mailboxes").select(["id", "address", "display_name", "is_primary"]).where("tenant_id", "=", s.tenantId).where("user_id", "=", s.userId).where("id", "in", turn.mailboxIds).orderBy("address").execute();
      return { text: "The user's mailboxes in this view:", data: [{ label: "mailboxes", text: rows.map((r) => `${r.id}: ${who({ name: r.display_name, address: r.address })}${r.is_primary ? " (primary)" : ""}`).join("\n") }] };
    },
  };

  const listFolders: AiTool<{ mailboxId?: unknown }> = {
    name: "list_folders",
    description: "Folders of the user's mailboxes in the current view (or of one mailbox): id, mailbox id, name and role (inbox, sent, archive, …).",
    inputSchema: { type: "object", properties: { mailboxId: { type: "string" } }, additionalProperties: false },
    async run(s, input) {
      const ids = input.mailboxId === undefined ? turn.mailboxIds : [uuid(input.mailboxId, "mailboxId")];
      if (!ids.every((id) => allowed.has(id))) throw notFound("Mailbox");
      const rows = await db
        .selectFrom("folders")
        .select(["id", "mailbox_id", "path", "special_use"])
        .where("tenant_id", "=", s.tenantId)
        .where("mailbox_id", "in", ids)
        .where("missing_since", "is", null)
        .where("selectable", "=", true)
        .orderBy("mailbox_id")
        .orderBy("path")
        .execute();
      return { text: `${rows.length} folder(s):`, data: [{ label: "folders", text: rows.map((f) => `${f.id} (mailbox ${f.mailbox_id}): ${f.path}${f.special_use ? ` [${f.special_use}]` : ""}`).join("\n") }] };
    },
  };

  const prepareDraft: AiTool<{ replyToMessageId?: unknown; to?: unknown; subject?: unknown; body?: unknown }> = {
    name: "prepare_draft",
    description:
      "Save a draft for the user to review in the composer. It is never sent: the user opens, edits and sends it. With replyToMessageId it answers that message (recipients and subject follow the message unless given).",
    inputSchema: {
      type: "object",
      properties: {
        replyToMessageId: { type: "string", description: "A message id from get_thread" },
        to: { type: "array", items: { type: "string", description: "An email address" }, maxItems: 20 },
        subject: { type: "string", maxLength: 300 },
        body: { type: "string", description: "Plain text, paragraphs separated by a blank line" },
      },
      required: ["body"],
      additionalProperties: false,
    },
    async run(s, input) {
      if (draftsMade >= MAX_DRAFTS_PER_TURN) throw invalid(`at most ${MAX_DRAFTS_PER_TURN} drafts per request`);
      const p = { tenantId: s.tenantId, userId: s.userId };
      const body = str(input.body, "body", 20_000, 1);
      let to: string[] | undefined;
      if (input.to !== undefined) {
        if (!Array.isArray(input.to) || input.to.length > 20) throw invalid("to must be a list of at most 20 addresses");
        to = input.to.map((a) => {
          if (typeof a !== "string" || a.length > 254 || !PLAIN_ADDRESS.test(a.trim())) throw invalid("to must hold plain email addresses");
          return a.trim();
        });
      }
      let subject = input.subject === undefined ? undefined : str(input.subject, "subject", 300);
      let mailboxId: string;
      let replyTo: string | null = null;
      const known = new Set<string>();
      if (input.replyToMessageId !== undefined) {
        const m = await db
          .selectFrom("messages")
          .select(["id", "mailbox_id", "subject", "from_addrs", "reply_to_addrs", "to_addrs", "cc_addrs"])
          .where("id", "=", uuid(input.replyToMessageId, "replyToMessageId"))
          .where("tenant_id", "=", s.tenantId)
          .where("mailbox_id", "in", turn.mailboxIds)
          .executeTakeFirst();
        if (!m) throw notFound("Message");
        replyTo = m.id;
        mailboxId = m.mailbox_id;
        for (const a of [...m.from_addrs, ...m.reply_to_addrs, ...m.to_addrs, ...m.cc_addrs]) known.add(a.address.toLowerCase());
        const fromSelf = m.from_addrs[0] && turn.scope.self.has(m.from_addrs[0].address.toLowerCase());
        to ??= (fromSelf ? m.to_addrs : m.reply_to_addrs.length ? m.reply_to_addrs : m.from_addrs).map((a) => a.address);
        subject ??= replySubject(m.subject);
      } else {
        if (!to?.length) throw invalid("to is required for a new message");
        const primary = await db.selectFrom("mailboxes").select("id").where("tenant_id", "=", s.tenantId).where("user_id", "=", s.userId).where("is_primary", "=", true).executeTakeFirst();
        mailboxId = primary && allowed.has(primary.id) ? primary.id : turn.mailboxIds[0]!;
      }
      if (!to.length) throw invalid("the draft has no recipient");
      // Recipients the user never wrote to and who are not in the answered message: shown as new in the app.
      const lower = [...new Set(to.map((a) => a.toLowerCase()))];
      const contacts = await db.selectFrom("contacts").select("address").where("tenant_id", "=", s.tenantId).where("user_id", "=", s.userId).where("address", "in", lower).where("sent_count", ">", 0).execute();
      for (const c of contacts) known.add(c.address);
      const newRecipients = lower.filter((a) => !known.has(a));
      const draft = await drafts.create(p, {
        mailboxId,
        replyToMessageId: replyTo,
        forwardOfMessageId: null,
        to: to.map((address) => ({ name: null, address })),
        cc: [],
        bcc: [],
        subject: subject ?? "",
        html: textToHtml(body),
        text: body,
        attachmentIds: [],
      });
      draftsMade += 1;
      const excerpt = body.trim().replace(/\n{3,}/g, "\n\n").slice(0, 300);
      const event: AiToolEvent = { type: "draft", draftId: draft.id, mailboxId, replyToMessageId: replyTo, to: lower, subject: subject ?? "", excerpt, newRecipients };
      return { text: `Draft ${draft.id} saved. It is NOT sent: the user reviews it and sends it themselves.`, events: [event] };
    },
  };

  const proposeAction: AiTool<{ action?: unknown; threadIds?: unknown; folderId?: unknown }> = {
    name: "propose_action",
    description:
      "Suggest an action on threads (archive, moveToInbox, trash, spam, star, unstar, markRead, markUnread, or move to folderId). Nothing is done: the user sees a button and confirms it in the app.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...PROPOSAL_ACTIONS] },
        threadIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 },
        folderId: { type: "string", description: "Target of move, from list_folders" },
      },
      required: ["action", "threadIds"],
      additionalProperties: false,
    },
    async run(s, input) {
      if (proposals >= MAX_PROPOSALS_PER_TURN) throw invalid(`at most ${MAX_PROPOSALS_PER_TURN} proposals per request`);
      if (!PROPOSAL_ACTIONS.includes(input.action as ProposalAction)) throw invalid(`action must be one of ${PROPOSAL_ACTIONS.join(", ")}`);
      const action = input.action as ProposalAction;
      if (!Array.isArray(input.threadIds) || !input.threadIds.length || input.threadIds.length > 20) throw invalid("threadIds must list 1–20 thread ids");
      const ids = [...new Set(input.threadIds.map((t) => uuid(t, "threadIds")))];
      const threads = await db.selectFrom("threads").select(["id", "mailbox_id"]).where("tenant_id", "=", s.tenantId).where("mailbox_id", "in", turn.mailboxIds).where("id", "in", ids).execute();
      if (threads.length !== ids.length) throw notFound("Thread");
      let folder: { id: string; path: string } | undefined;
      if (action === "move") {
        const mailboxes = new Set(threads.map((t) => t.mailbox_id));
        if (mailboxes.size !== 1) throw invalid("move needs threads of one mailbox");
        folder = await db
          .selectFrom("folders")
          .select(["id", "path"])
          .where("id", "=", uuid(input.folderId, "folderId"))
          .where("tenant_id", "=", s.tenantId)
          .where("mailbox_id", "=", [...mailboxes][0]!)
          .where("missing_since", "is", null)
          .where("selectable", "=", true)
          .executeTakeFirst();
        if (!folder) throw notFound("Folder");
      } else if (input.folderId !== undefined) throw invalid("folderId is only for move");
      proposals += 1;
      // The user confirms knowing exactly which threads: subject and first sender of each, as the list shows them.
      const shown = await summaries(db, turn.scope, await db.selectFrom("threads as t").select([...THREAD_COLUMNS]).where("t.tenant_id", "=", s.tenantId).where("t.id", "in", ids).execute());
      const targets = ids.map((id) => {
        const th = shown.find((x) => x.id === id);
        const from = th?.participants[0];
        return { threadId: id, subject: th?.subject ?? null, from: from ? from.name || from.address : null };
      });
      const event: AiToolEvent = { type: "proposal", id: randomUUID(), action, threadIds: ids, threads: targets, folderId: folder?.id ?? null, folderName: folder?.path ?? null };
      return { text: "Proposed to the user. Nothing has been done; the user decides in the app." , events: [event] };
    },
  };

  return [searchMail, getThread, listMailboxes, listFolders, prepareDraft, proposeAction] as AiTool<never, ToolOutput>[];
}
