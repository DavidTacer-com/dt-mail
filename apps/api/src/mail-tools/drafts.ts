import type { Database, Kysely, Transaction } from "@dt-mail/db";
import { signatureBlock, signatureText } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { PLAIN_ADDRESS, type DraftInputDto } from "../drafts/drafts.dto.js";
import { notFound } from "../mail/mail.queries.js";

// Draft side of the mail tools shared by the in-app assistant (`prepare_draft`, ADR-062) and the MCP draft tools
// (TASK-042-3, ADR-068): the same reply defaults, address rules and `newRecipients` marker. Bodies are plain text turned
// into paragraphs, so no model- or client-made HTML reaches a draft. Nothing here sends anything.

export const MAX_RECIPIENTS = 20;
export const MAX_BODY_CHARS = 20_000;
export const MAX_SUBJECT_CHARS = 300;

const invalid = (field: string, issue: string) => new ApiException("validation_failed", `${field}: ${issue}`, [{ field, issue }]);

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

export const replySubject = (s: string | null) => (s && /^\s*(re|odg)\s*:/i.test(s) ? s.trim() : `Re: ${s?.trim() ?? ""}`.trim());

/** A list of plain addresses (trimmed), at most 20; undefined stays undefined. */
export function addressList(v: unknown, field: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > MAX_RECIPIENTS) throw invalid(field, `a list of at most ${MAX_RECIPIENTS} addresses`);
  return v.map((a) => {
    if (typeof a !== "string" || a.length > 254 || !PLAIN_ADDRESS.test(a.trim())) throw invalid(field, "plain email addresses");
    return a.trim();
  });
}

/**
 * The draft's HTML and text from a plain-text body, with the mailbox's signature below it when the mailbox's option for
 * this kind of message (new or reply) is on — as the web composer inserts it (ADR-067: paths other than the composer
 * insert it themselves; the worker never adds one). The signature is stored cleaned, so it is used as is; an HTML
 * signature goes in its marked block, so the composer shows it as one block when the user opens the draft (ADR-070).
 */
export async function bodyWithSignature(db: Kysely<Database>, p: Principal, mailboxId: string, reply: boolean, body: string): Promise<{ html: string; text: string }> {
  const mb = await db
    .selectFrom("mailboxes")
    .select(["signature_html", "signature_on_new", "signature_on_reply", "signature_mode"])
    .where("id", "=", mailboxId)
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .executeTakeFirst();
  const sig = mb && (reply ? mb.signature_on_reply : mb.signature_on_new) ? mb.signature_html : null;
  if (!sig) return { html: textToHtml(body), text: body };
  return { html: `${textToHtml(body)}${signatureBlock(sig, mb!.signature_mode)}`, text: `${body.replace(/\s+$/, "")}\n\n${signatureText(sig)}` };
}

export interface DraftRequest {
  replyToMessageId?: string;
  mailboxId?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body: string;
  /** Add the mailbox's signature as the composer would (MCP and assistant drafts, TASK-042-4, ADR-067). */
  signature?: boolean;
}

/**
 * The input for `DraftsService.create` from a tool's request, within `mailboxIds` (the caller's, already checked).
 * A reply answers the message: recipients and subject follow it unless given. `newRecipients`: addresses the user never
 * wrote to and that are not in the answered message (a draft "to" an address taken from a hostile mail stands out).
 */
export async function draftInput(
  db: Kysely<Database>,
  p: Principal,
  mailboxIds: string[],
  self: Set<string>,
  r: DraftRequest,
): Promise<{ input: DraftInputDto; newRecipients: string[] }> {
  let { to, subject } = r;
  let mailboxId: string;
  let replyTo: string | null = null;
  const known = new Set<string>();
  if (r.replyToMessageId !== undefined) {
    const m = mailboxIds.length
      ? await db
          .selectFrom("messages")
          .select(["id", "mailbox_id", "subject", "from_addrs", "reply_to_addrs", "to_addrs", "cc_addrs"])
          .where("id", "=", r.replyToMessageId)
          .where("tenant_id", "=", p.tenantId)
          .where("mailbox_id", "in", mailboxIds)
          .executeTakeFirst()
      : undefined;
    if (!m) throw notFound("Message");
    replyTo = m.id;
    mailboxId = m.mailbox_id;
    for (const a of [...m.from_addrs, ...m.reply_to_addrs, ...m.to_addrs, ...m.cc_addrs]) known.add(a.address.toLowerCase());
    const fromSelf = m.from_addrs[0] && self.has(m.from_addrs[0].address.toLowerCase());
    to ??= (fromSelf ? m.to_addrs : m.reply_to_addrs.length ? m.reply_to_addrs : m.from_addrs).map((a) => a.address);
    subject ??= replySubject(m.subject);
  } else {
    if (!to?.length) throw invalid("to", "required for a new message");
    if (r.mailboxId !== undefined) {
      if (!mailboxIds.includes(r.mailboxId)) throw notFound("Mailbox");
      mailboxId = r.mailboxId;
    } else {
      const primary = await db.selectFrom("mailboxes").select("id").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("is_primary", "=", true).executeTakeFirst();
      if (!mailboxIds.length) throw notFound("Mailbox");
      mailboxId = primary && mailboxIds.includes(primary.id) ? primary.id : mailboxIds[0]!;
    }
  }
  if (!to.length) throw invalid("to", "the draft has no recipient");
  const all = [...to, ...(r.cc ?? []), ...(r.bcc ?? [])];
  const lower = [...new Set(all.map((a) => a.toLowerCase()))];
  const contacts = lower.length
    ? await db.selectFrom("contacts").select("address").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("address", "in", lower).where("sent_count", ">", 0).execute()
    : [];
  for (const c of contacts) known.add(c.address);
  for (const s of self) known.add(s);
  const addr = (list: string[] | undefined) => (list ?? []).map((address) => ({ name: null, address }));
  const content = r.signature ? await bodyWithSignature(db, p, mailboxId, replyTo !== null, r.body) : { html: textToHtml(r.body), text: r.body };
  return {
    input: {
      mailboxId,
      replyToMessageId: replyTo,
      forwardOfMessageId: null,
      to: addr(to),
      cc: addr(r.cc),
      bcc: addr(r.bcc),
      subject: subject ?? "",
      html: content.html,
      text: content.text,
      attachmentIds: [],
    },
    newRecipients: lower.filter((a) => !known.has(a)),
  };
}

/**
 * Of `lower` (lower-case addresses), the ones the user knows: their own mailboxes, people they have sent to, and the
 * participants of the message a reply answers — the complement is `newRecipients`, as `draftInput` marks them.
 */
export async function knownAddresses(db: Kysely<Database> | Transaction<Database>, p: Principal, lower: string[], replyToMessageId: string | null, mailboxId: string): Promise<Set<string>> {
  const known = new Set<string>();
  if (!lower.length) return known;
  const own = await db.selectFrom("mailboxes").select("address").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
  for (const m of own) known.add(m.address.toLowerCase());
  const contacts = await db.selectFrom("contacts").select("address").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("address", "in", lower).where("sent_count", ">", 0).execute();
  for (const c of contacts) known.add(c.address);
  if (replyToMessageId) {
    const m = await db.selectFrom("messages").select(["from_addrs", "reply_to_addrs", "to_addrs", "cc_addrs"]).where("id", "=", replyToMessageId).where("tenant_id", "=", p.tenantId).where("mailbox_id", "=", mailboxId).executeTakeFirst();
    if (m) for (const a of [...m.from_addrs, ...m.reply_to_addrs, ...m.to_addrs, ...m.cc_addrs]) known.add(a.address.toLowerCase());
  }
  return known;
}
