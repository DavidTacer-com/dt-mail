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

const MAX_ID = 998; // RFC 5322 line length; longer ids are garbage and fall back to the hash identity
const MAX_REFERENCES = 100;

/** `<abc@host>` → `abc@host`; empty, oversized or bracket-less garbage → null. */
export function normalizeMessageId(value: string | undefined | null): string | null {
  if (!value) return null;
  const m = /<([^<>\s]+)>/.exec(value);
  const id = (m ? m[1]! : value.trim()).trim();
  if (!id || id.length > MAX_ID || /[\s<>]/.test(id)) return null;
  return id;
}

/** Message-IDs of a raw `References:` header block (unfolded), oldest first, de-duplicated, capped. */
export function parseReferences(headerBlock: string): string[] {
  const value = headerBlock.replace(/\r?\n[ \t]+/g, " ").replace(/^references:/i, "");
  const out: string[] = [];
  for (const m of value.matchAll(/<([^<>\s]+)>/g)) {
    const id = m[1]!;
    if (id.length <= MAX_ID && !out.includes(id)) out.push(id);
  }
  return out.slice(-MAX_REFERENCES);
}

function addresses(list: MessageAddressObject[] | undefined): MailAddress[] {
  return (list ?? [])
    .filter((a) => a.address || a.name)
    .map((a) => ({ name: a.name ?? "", address: (a.address ?? "").toLowerCase() }));
}

function validDate(value: Date | string | undefined): Date | null {
  if (value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True when the structure holds a part a user would see as an attachment (not inline images with a Content-ID). */
export function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  const type = node.type.toLowerCase();
  if (type === "message/rfc822") return true;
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
 * Identity of a message within a mailbox (architecture §4.5): its Message-ID, otherwise a hash of date, sender,
 * subject and size. The same message in two folders gets the same key, so it is one `messages` row.
 */
export function identityKey(messageId: string | null, sentAt: Date | null, from: MailAddress[], subject: string | null, size: number): string {
  if (messageId) return `m:${messageId}`;
  const material = [sentAt?.toISOString() ?? "", from[0]?.address ?? "", subject ?? "", String(size)].join("\n");
  return `h:${createHash("sha256").update(material).digest("hex")}`;
}

const SYSTEM_FLAGS = new Set(["\\seen", "\\flagged", "\\answered", "\\draft", "\\recent", "\\deleted"]);

export function envelopeRow(msg: FetchMessageObject): EnvelopeRow {
  const env = msg.envelope ?? {};
  const flags = msg.flags ?? new Set<string>();
  const lower = new Set([...flags].map((f) => f.toLowerCase()));
  const from = addresses(env.from);
  const sentAt = validDate(env.date);
  const subject = env.subject ?? null;
  const size = msg.size ?? 0;
  const messageIdHdr = normalizeMessageId(env.messageId);
  return {
    uid: msg.uid,
    modseq: msg.modseq === undefined ? null : msg.modseq.toString(),
    identityKey: identityKey(messageIdHdr, sentAt, from, subject, size),
    messageIdHdr,
    inReplyTo: normalizeMessageId(env.inReplyTo),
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
    receivedAt: validDate(msg.internalDate) ?? sentAt ?? new Date(0),
    size,
    hasAttachments: hasAttachment(msg.bodyStructure),
    seen: lower.has("\\seen"),
    flagged: lower.has("\\flagged"),
    answered: lower.has("\\answered"),
    draft: lower.has("\\draft"),
    keywords: [...flags].filter((f) => !SYSTEM_FLAGS.has(f.toLowerCase())).sort(),
  };
}
