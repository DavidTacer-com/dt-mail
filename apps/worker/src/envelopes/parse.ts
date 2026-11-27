import { createHash } from "node:crypto";
import type { MailAddress } from "@dt-mail/db";
import type { FetchMessageObject, FetchQueryObject, MessageAddressObject, MessageStructureObject } from "imapflow";

/** What the initial sync fetches per message (envelope, flags, structure, dates, size, References). */
export const ENVELOPE_QUERY: FetchQueryObject = {
  uid: true,
  envelope: true,
  flags: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  headers: ["references"],
};

/** One fetched message, mapped to the `messages` and `message_locations` columns. */
export interface EnvelopeRow {
  uid: number;
  modseq: string | null;
  identityKey: string;
  messageIdHdr: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string | null;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  sentAt: Date | null;
  receivedAt: Date;
  size: number;
  hasAttachments: boolean;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  keywords: string[];
}

/** Ids are stored and indexed; a btree entry must stay far below 2704 bytes. Counted in UTF-8 bytes. */
export const MAX_ID_BYTES = 500;
const MAX_REFERENCES = 100;
const MAX_SIZE = 2_147_483_647; // integer column

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * Makes text safe for PostgreSQL: no NUL (text and jsonb reject it) and no lone UTF-16 surrogates (jsonb rejects the
 * `\ud800` escape that JSON.stringify writes). Any sender can put these in a header; one such mail must not stop the
 * sync (review round 1).
 */
export function cleanText(value: string): string {
  return value.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\ufffd");
}

/** `<abc@host>` → `abc@host`; empty or bracket-less garbage → null. Oversized ids are returned (see `fitsId`). */
export function normalizeMessageId(value: string | undefined | null): string | null {
  if (!value) return null;
  const m = /<([^<>\s]+)>/.exec(value);
  const id = cleanText((m ? m[1]! : value.trim()).trim());
  if (!id || /[\s<>]/.test(id)) return null;
  return id;
}

const fitsId = (id: string | null): id is string => id !== null && Buffer.byteLength(id, "utf8") <= MAX_ID_BYTES;

/** Message-IDs of a raw `References:` header block (unfolded), oldest first, de-duplicated, capped. */
export function parseReferences(headerBlock: string): string[] {
  const value = headerBlock.replace(/\r?\n[ \t]+/g, " ").replace(/^references:/i, "");
  const out: string[] = [];
  for (const m of value.matchAll(/<([^<>\s]+)>/g)) {
    const id = cleanText(m[1]!);
    if (id && fitsId(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(-MAX_REFERENCES);
}

function addresses(list: MessageAddressObject[] | undefined): MailAddress[] {
  return (list ?? [])
    .filter((a) => a.address || a.name)
    .map((a) => ({ name: cleanText(a.name ?? ""), address: cleanText(a.address ?? "").toLowerCase() }));
}

function validDate(value: Date | string | undefined): Date | null {
  if (value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const SIGNATURE_TYPES = new Set(["application/pkcs7-signature", "application/x-pkcs7-signature", "application/pgp-signature"]);

/** True when the structure holds a part a user would see as an attachment (not inline images with a Content-ID). */
export function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  const type = node.type.toLowerCase();
  if (type === "message/rfc822") return true;
  // Signatures of signed mail (S/MIME, OpenPGP) are not something the user opens.
  if (SIGNATURE_TYPES.has(type)) return false;
  if (node.childNodes?.length) return node.childNodes.some(hasAttachment);
  if (type.startsWith("multipart/")) return false;
  const disposition = node.disposition?.toLowerCase();
  if (disposition === "attachment") return true;
  const named = Boolean(node.dispositionParameters?.filename || node.parameters?.name);
  if (disposition === "inline" && node.id) return false;
  if (type.startsWith("text/")) return named;
  return !(node.id && !named);
}

/**
 * Identity of a message within a mailbox (architecture §4.5): its Message-ID (`m:`; a Message-ID too long to index is
 * hashed, `m#`), otherwise a hash of date, sender, subject and size (`h:`). `date` is the Date header, or the
 * INTERNALDATE when there is none, so two header-less alerts with the same text stay two messages. The same message in
 * two folders gets the same key, so it is one `messages` row.
 */
export function identityKey(messageId: string | null, date: Date | null, from: MailAddress[], subject: string | null, size: number): string {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  if (messageId) return fitsId(messageId) ? `m:${messageId}` : `m#${sha(messageId)}`;
  return `h:${sha([date?.toISOString() ?? "", from[0]?.address ?? "", subject ?? "", String(size)].join("\n"))}`;
}

const SYSTEM_FLAGS = new Set(["\\seen", "\\flagged", "\\answered", "\\draft", "\\recent", "\\deleted"]);

export function envelopeRow(msg: FetchMessageObject): EnvelopeRow {
  const env = msg.envelope ?? {};
  const flags = msg.flags ?? new Set<string>();
  const lower = new Set([...flags].map((f) => f.toLowerCase()));
  const from = addresses(env.from);
  const sentAt = validDate(env.date);
  const subject = env.subject === undefined ? null : cleanText(env.subject);
  const size = Math.min(Math.max(msg.size ?? 0, 0), MAX_SIZE);
  const messageId = normalizeMessageId(env.messageId);
  const inReplyTo = normalizeMessageId(env.inReplyTo);
  const internalDate = validDate(msg.internalDate);
  return {
    uid: msg.uid,
    modseq: msg.modseq === undefined ? null : msg.modseq.toString(),
    identityKey: identityKey(messageId, sentAt ?? internalDate, from, subject, size),
    messageIdHdr: fitsId(messageId) ? messageId : null,
    inReplyTo: fitsId(inReplyTo) ? inReplyTo : null,
    references: parseReferences(msg.headers?.toString("utf8") ?? ""),
    subject,
    from,
    to: addresses(env.to),
    cc: addresses(env.cc),
    bcc: addresses(env.bcc),
    replyTo: addresses(env.replyTo),
    sentAt,
    // INTERNALDATE is always sent by the server; fall back to the Date header, then to the epoch (never "now", which
    // would put an old message at the top of the list).
    receivedAt: internalDate ?? sentAt ?? new Date(0),
    size,
    hasAttachments: hasAttachment(msg.bodyStructure),
    seen: lower.has("\\seen"),
    flagged: lower.has("\\flagged"),
    answered: lower.has("\\answered"),
    draft: lower.has("\\draft"),
    keywords: [...flags].filter((f) => !SYSTEM_FLAGS.has(f.toLowerCase())).map(cleanText).sort(),
  };
}
