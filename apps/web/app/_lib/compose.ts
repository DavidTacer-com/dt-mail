import { signatureBlock } from "@dt-mail/mail-html/signature-shared";
import { GMAIL_QUOTE_STYLE } from "@dt-mail/mail-html/quote";
import type { Draft, DraftAttachment, DraftInput, Identity, MessageBody, MessageMeta, Upload } from "./api";

/** Pure composer logic (TASK-018): recipients, reply/forward set-up, the draft body sent to the api. */

export interface Recipient {
  name: string | null;
  address: string;
  /** false: kept in the field for the user to fix, never sent to the api (it would reject the draft). */
  valid: boolean;
}

/** Forward is made by the api (`forwardMessage`, TASK-018d): the forwarded part and the attachments are server-side. */
export type ReplyKind = "reply" | "replyAll";

/** What a new composer window starts with. */
export interface ComposeInit {
  mailboxId?: string;
  to?: Recipient[];
  cc?: Recipient[];
  subject?: string;
  html?: string;
  replyToMessageId?: string;
}

export interface ComposeFields {
  mailboxId: string;
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  html: string;
  text: string;
  attachments: DraftAttachment[];
  replyToMessageId: string | null;
  forwardOfMessageId: string | null;
  /** A forward whose forwarded part the user removed (TASK-078): every later save says so (`dropForwarded`). */
  dropForwarded?: boolean;
}

/**
 * The api's address rule (api.md §Drafts; same pattern as `PLAIN_ADDRESS` in apps/api/src/drafts/drafts.dto.ts, which
 * also runs validator's isEmail): `local@domain.tld`, Unicode allowed, no spaces, controls, quotes, commas, colons,
 * angle brackets, semicolons, backslashes or brackets, a dot in the domain.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what the rule refuses
const ADDRESS = /^[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@[\\\]\u2028\u2029]+@[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@[\\\]\u2028\u2029]+\.[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@.[\\\]\u2028\u2029]{2,}$/u;

/** Domain labels as validator's isFQDN checks them: letters and digits, inner hyphens, ≤ 63; the TLD letters only. */
const LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u;
const TLD = /^(?:\p{L}{2,63}|xn--[a-z0-9-]{2,59})$/iu;

/** The pattern plus the isEmail rules the api also applies (dots, lengths, labels), so a typo is caught here. */
export function isAddress(value: string): boolean {
  if (value.length > 254 || !ADDRESS.test(value) || value.includes("..")) return false;
  const at = value.lastIndexOf("@");
  const local = value.slice(0, at);
  const labels = value.slice(at + 1).split(".");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".")) return false;
  return labels.every((l) => LABEL.test(l)) && TLD.test(labels.at(-1)!);
}

/** The api's per-list and per-draft limits (api.md §Drafts). */
export const MAX_RECIPIENTS = 100;
export const MAX_ATTACHMENTS = 50;
export const MAX_NAME = 200;

/** One typed entry: `ana@primer.si`, `Ana Novak <ana@primer.si>` or `"Novak, Ana" <ana@primer.si>`. */
export function parseRecipient(raw: string): Recipient | null {
  const value = raw.trim();
  if (!value) return null;
  const angled = /^(.*?)<([^<>]*)>$/.exec(value);
  if (angled) {
    const name = angled[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/[\r\n]+/g, " ").trim().slice(0, MAX_NAME) || null;
    const address = angled[2]!.trim();
    return { name, address, valid: isAddress(address) };
  }
  return { name: null, address: value, valid: isAddress(value) };
}

/** Pasted or typed text with several entries; commas inside quotes belong to the name. */
export function parseRecipients(text: string): Recipient[] {
  const out: Recipient[] = [];
  let current = "";
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "," || ch === ";" || ch === "\n")) {
      const r = parseRecipient(current);
      if (r) out.push(r);
      current = "";
    } else current += ch;
  }
  const last = parseRecipient(current);
  if (last) out.push(last);
  return out;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Adds without duplicates (addresses compare case-insensitively); entries beyond the api's limit are marked invalid. */
export function addRecipients(list: Recipient[], more: Recipient[]): Recipient[] {
  const out = [...list];
  for (const r of more) if (!out.some((x) => same(x.address, r.address))) out.push(out.length >= MAX_RECIPIENTS ? { ...r, valid: false } : r);
  return out;
}

const PREFIX = /^\s*((re|odg|aw|sv|fw|fwd|wg|posr)\s*(\[\d+\])?\s*:\s*)+/i;

export function replySubject(subject: string | null): string {
  const s = (subject ?? "").trim();
  return /^\s*(re|odg|aw|sv)\s*:/i.test(s) ? s : `Re: ${s.replace(PREFIX, "")}`.trim();
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A plain-text body as paragraphs with line breaks, for the editor. */
export function textToHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n+/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const toRecipient = (a: { name: string | null; address: string }): Recipient => ({ name: a.name, address: a.address, valid: isAddress(a.address) });

/**
 * Recipients, subject and quoted body for reply or reply all of `meta` (never attachments). `own` are the user's addresses:
 * they are never added as recipients of a reply all; replying to one's own message goes to its recipients.
 */
export function replyInit(
  kind: ReplyKind,
  meta: MessageMeta,
  thread: { subject: string | null; mailboxId: string },
  own: string[],
  quote: { header: string; body: MessageBody | null },
): ComposeInit {
  const mine = (a: { address: string }) => own.some((o) => same(o, a.address));
  // Paragraphs left empty once images are gone (the editor has no images) would show as uneven gaps in the quote.
  const original = (quote.body?.html ?? (quote.body?.text ? textToHtml(quote.body.text) : "")).replace(/<p[^>]*>(?:\s|&nbsp;|<img[^>]*>|<br\s*\/?>)*<\/p>/gi, "");
  // The attribution belongs to the quote, not to the reply. Gmail's structure (TASK-068): the composer shows it collapsed
  // behind "⋯", and the recipients' clients (Gmail, Apple Mail, Outlook) recognise and collapse it too.
  const quoted = `<p></p>${quoteBlock(quote.header, original)}`;
  const base = meta.isSelf ? meta.to : meta.replyTo.length ? meta.replyTo : meta.from ? [meta.from] : [];
  const to = addRecipients([], base.map(toRecipient));
  let cc: Recipient[] = [];
  if (kind === "replyAll") {
    const others = [...(meta.isSelf ? [] : meta.to), ...meta.cc].filter((a) => !mine(a) && !to.some((r) => same(r.address, a.address)));
    cc = addRecipients([], others.map(toRecipient));
  }
  return { mailboxId: thread.mailboxId, to, cc, subject: replySubject(thread.subject), html: quoted, replyToMessageId: meta.id };
}

/** Where a reply's quote starts in the editor's HTML (`<div class="gmail_quote"`, or an older draft's `<blockquote`), or -1. */
export function quoteStart(html: string, from = 0): number {
  const gmail = html.indexOf('<div class="gmail_quote"', from);
  return gmail >= 0 ? gmail : html.indexOf("<blockquote", from);
}

/** A reply's quoted history in Gmail's structure (TASK-068): the attribution, then the quoted message. */
export const quoteBlock = (header: string, html: string) =>
  `<div class="gmail_quote"><div class="gmail_attr">${escapeHtml(header)}</div><blockquote class="gmail_quote" style="${GMAIL_QUOTE_STYLE}">${html}</blockquote></div>`;

export function fieldsFromDraft(d: Draft): ComposeFields {
  return {
    mailboxId: d.mailboxId,
    to: d.to.map(toRecipient),
    cc: d.cc.map(toRecipient),
    bcc: d.bcc.map(toRecipient),
    subject: d.subject,
    html: d.html,
    text: d.text,
    attachments: d.attachments,
    replyToMessageId: d.replyToMessageId,
    forwardOfMessageId: d.forwardOfMessageId,
  };
}

/** True when there is nothing worth keeping; `baseline` is the text the window started with (signature, quote). */
export function isEmpty(f: ComposeFields, baseline = ""): boolean {
  return !f.to.length && !f.cc.length && !f.bcc.length && !f.subject.trim() && f.text.trim() === baseline.trim() && !f.attachments.length;
}

/**
 * Nothing the user wrote (TASK-018f): recipients, subject, text and attachments are as the window started (a reply's
 * prefilled To, "Re:" subject, signature and quote). Such a window is never stored, and closing it discards a draft it
 * saved meanwhile, so an opened-and-closed reply leaves no quote-only draft behind.
 */
export function unchanged(f: ComposeFields, start: ComposeFields): boolean {
  const list = (r: Recipient[]) => r.map((x) => x.address.trim().toLowerCase()).join(",");
  return (
    list(f.to) === list(start.to) &&
    list(f.cc) === list(start.cc) &&
    list(f.bcc) === list(start.bcc) &&
    f.subject.trim() === start.subject.trim() &&
    f.text.trim() === start.text.trim() &&
    f.attachments.map((a) => a.id).join(",") === start.attachments.map((a) => a.id).join(",")
  );
}

/** The api body: only valid recipients (invalid ones stay in the field, marked). */
export function draftInput(f: ComposeFields): DraftInput {
  const addr = (list: Recipient[]) => list.filter((r) => r.valid).map((r) => ({ name: r.name, address: r.address }));
  return {
    mailboxId: f.mailboxId,
    replyToMessageId: f.replyToMessageId,
    forwardOfMessageId: f.forwardOfMessageId,
    to: addr(f.to),
    cc: addr(f.cc),
    bcc: addr(f.bcc),
    subject: f.subject,
    html: f.html,
    text: f.text,
    attachmentIds: f.attachments.map((a) => a.id),
  };
}

/** Links typed into the link field: web and mail links only (no javascript:, data:, file:). */
export function safeLink(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (isAddress(value)) return `mailto:${value}`;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol === "mailto:") return isAddress(decodeURIComponent(url.pathname)) ? url.href : null;
    // Web links need a real host ("/path" would otherwise become https://path/).
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * An image address the editor and signatures accept (TASK-041): `https:` with a real host, nothing else (`http:` would
 * be mixed content and is refused by the api's signature rules, `data:` is not stored).
 */
export function imageSource(input: string): string | null {
  const value = input.trim();
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

/** A link in a signature: as `safeLink`, but `https:` or `mailto:` only (the api keeps no other link in a signature). */
export function signatureLink(input: string): string | null {
  const href = safeLink(input);
  return href && /^(https:|mailto:)/i.test(href) ? href : null;
}

/** Which kind of message a signature goes into: a new message, or a reply / reply all / forward. */
export type SignatureKind = "new" | "reply";

/**
 * The identity's signature for that kind of message, or "" when it has none or it is not used there (TASK-041). An
 * HTML signature comes in its marked block, which the editor keeps as one non-editable node (TASK-041b, ADR-070).
 */
export function signatureFor(identity: Pick<Identity, "signatureHtml" | "signatureOnNew" | "signatureOnReply"> & { signatureMode?: Identity["signatureMode"] } | undefined, kind: SignatureKind): string {
  if (!identity?.signatureHtml) return "";
  return (kind === "new" ? identity.signatureOnNew : identity.signatureOnReply) ? signatureBlock(identity.signatureHtml, identity.signatureMode ?? "simple") : "";
}

/**
 * Without the empty paragraphs at the end when they are TipTap's trailing node: after a quote that follows the
 * signature (`tail`), or after a block that is not a paragraph (an HTML signature block, a list; TASK-041b). Else as it is.
 */
export const settled = (html: string, tail: string) => (tail || /<\/(?:div|blockquote|ul|ol)>(?:<p><\/p>)+$/.test(html) ? html.replace(/(?:<p><\/p>)+$/, "") : html);

/**
 * The body above an inserted signature block, or null when the block (and the quote after it) is no longer the untouched
 * end of the body. Empty paragraphs after a quote do not count: TipTap's trailing-node plugin adds one after a closing
 * blockquote with the first transaction after the editor started, sometimes after the start was recorded (TASK-041).
 */
export function signatureHead(html: string, block: { html: string; tail: string }): string | null {
  const body = settled(html, block.tail);
  const end = settled(block.html + block.tail, block.tail);
  return body.endsWith(end) ? body.slice(0, body.length - end.length) : null;
}

/** The api's attachment cap (api.md §Drafts): 25 MB per file and together. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** An upload as a draft attachment (its bytes are in). */
export const readyAttachment = (u: Upload): DraftAttachment => ({ ...u, state: "ready", errorCode: null, inline: false });

/**
 * Why the draft cannot be sent yet because of its attachments (TASK-018d), in the order the user can act on:
 * forwarded copies still being fetched, copies that failed (remove them), or more than 25 MB together.
 */
export function attachmentProblem(list: DraftAttachment[]): "pending" | "failed" | "tooLarge" | null {
  if (list.some((a) => a.state === "pending")) return "pending";
  if (list.some((a) => a.state === "failed")) return "failed";
  if (list.reduce((n, a) => n + a.size, 0) > MAX_ATTACHMENT_BYTES) return "tooLarge";
  return null;
}

/** Newer states of the same attachments from the api (polled while copies are pending); the user's list wins. */
export function mergeAttachmentStates(list: DraftAttachment[], fresh: DraftAttachment[]): DraftAttachment[] {
  const byId = new Map(fresh.map((a) => [a.id, a]));
  let changed = false;
  const out = list.map((a) => {
    const f = byId.get(a.id);
    if (!f || (f.state === a.state && f.size === a.size && f.errorCode === a.errorCode)) return a;
    changed = true;
    return { ...a, state: f.state, size: f.size, errorCode: f.errorCode };
  });
  return changed ? out : list;
}
