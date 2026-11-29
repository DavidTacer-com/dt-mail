import { sql, type Kysely } from "kysely";
import type { Database, MailAddress } from "./schema.js";

// Full-text search documents (TASK-020, ADR-042). One weighted tsvector per message in `message_search`, over the
// `dt_search` configuration ('simple' + unaccent, migration 0025): A subject, B from, C to/cc/bcc, D body text. The
// worker builds the texts and writes them here; the api's search matches the same weights (`subject:`, `from:`, `to:`).

/**
 * Rules version of the search documents. `messages.search_version` below it = (re)indexed by the worker. Bump it when
 * the document changes (what is indexed, caps, weights); the worker then re-indexes every message from the database.
 */
export const SEARCH_VERSION = 1;
/** Body characters indexed per message; the rest of a very long body is not searchable. */
export const SEARCH_BODY_MAX = 64_000;
/** Characters per address list (a mailing list's To can hold hundreds of addresses). */
export const SEARCH_ADDRESSES_MAX = 8_000;
const SUBJECT_MAX = 2_000;

export interface SearchDocument {
  messageId: string;
  tenantId: string;
  mailboxId: string;
  subject: string;
  /** `addressText` of the From list. */
  from: string;
  /** `addressText` of To, Cc and Bcc. */
  to: string;
  /** Plain body text (the worker's choice of text part or HTML text). */
  body: string;
}

const clean = (s: string, max: number) => s.replace(/\0/g, "").slice(0, max);

/**
 * Searchable text of an address list: per address the name, the address, its local part and domain, and the address
 * split at punctuation, so `from:ana`, `from:ana.novak`, `from:primer.si` and the full address all match (PostgreSQL's
 * parser reads `ana.novak@primer.si` as one email token and `primer.si` as one host token).
 */
export function addressText(addrs: readonly MailAddress[], max = SEARCH_ADDRESSES_MAX): string {
  const parts: string[] = [];
  let length = 0;
  for (const a of addrs) {
    const address = a.address ?? "";
    const at = address.lastIndexOf("@");
    const local = at > 0 ? address.slice(0, at) : address;
    const domain = at > 0 ? address.slice(at + 1) : "";
    const text = [a.name ?? "", address, local, domain, address.replace(/[^\p{L}\p{N}]+/gu, " ")].filter(Boolean).join(" ");
    parts.push(text);
    length += text.length + 1;
    if (length >= max) break;
  }
  return clean(parts.join("\n"), max);
}

/**
 * Writes (or replaces) the search documents of these messages and sets their `search_version`; one statement each.
 * A message deleted meanwhile is skipped (the insert joins `messages`). Call it inside the transaction that locked the
 * rows, so a body stored meanwhile (which resets `search_version` to 0) is never marked indexed.
 */
export async function writeSearchDocuments(db: Kysely<Database>, docs: readonly SearchDocument[], version = SEARCH_VERSION): Promise<void> {
  if (!docs.length) return;
  const ids = docs.map((d) => d.messageId);
  const tenants = docs.map((d) => d.tenantId);
  await sql`
    insert into message_search (message_id, tenant_id, mailbox_id, tsv)
    select u.id, u.tenant_id, u.mailbox_id,
      setweight(to_tsvector('dt_search', u.subject), 'A') || setweight(to_tsvector('dt_search', u.from_text), 'B') ||
      setweight(to_tsvector('dt_search', u.to_text), 'C') || setweight(to_tsvector('dt_search', u.body), 'D')
    from unnest(${ids}::uuid[], ${tenants}::uuid[], ${docs.map((d) => d.mailboxId)}::uuid[], ${docs.map((d) => clean(d.subject, SUBJECT_MAX))}::text[],
      ${docs.map((d) => clean(d.from, SEARCH_ADDRESSES_MAX))}::text[], ${docs.map((d) => clean(d.to, SEARCH_ADDRESSES_MAX * 3))}::text[],
      ${docs.map((d) => clean(d.body, SEARCH_BODY_MAX))}::text[])
      as u(id, tenant_id, mailbox_id, subject, from_text, to_text, body)
    join messages m on m.id = u.id and m.tenant_id = u.tenant_id and m.mailbox_id = u.mailbox_id
    on conflict (message_id) do update set tsv = excluded.tsv, indexed_at = now()`.execute(db);
  await sql`
    update messages m set search_version = ${version}
    from unnest(${ids}::uuid[], ${tenants}::uuid[]) as u(id, tenant_id)
    where m.id = u.id and m.tenant_id = u.tenant_id`.execute(db);
}
