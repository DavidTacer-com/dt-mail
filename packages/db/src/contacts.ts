import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

// Recipient suggestions (TASK-039, ADR-054). `contacts` holds, per mailbox and address, how often the user sent to it
// and received from it and when. The worker derives events from stored messages (`messages.contacts_version`) and
// from sends it completed; this file only writes them.

/** Rules version of the counting. A message below it is not counted yet; the worker counts it (and so backfills). */
export const CONTACTS_VERSION = 1;

/** One address seen on one message. The caller normalised the address (lower case) and built `nameKey` (core `contactKey`). */
export interface ContactEvent {
  address: string;
  name: string;
  nameKey: string;
  kind: "sent" | "received";
  /** When the message was sent or received. */
  at: Date;
}

export interface ContactsOwner {
  tenantId: string;
  userId: string;
  mailboxId: string;
}

interface Aggregate {
  address: string;
  name: string;
  nameKey: string;
  nameAt: Date | null;
  sent: number;
  received: number;
  lastSent: Date | null;
  lastSeen: Date | null;
}

const later = (a: Date | null, b: Date) => (a && a >= b ? a : b);

/**
 * Adds the events to the mailbox's contacts: counts are added, `last_*` takes the later time, the name is the newest
 * non-empty one (events arrive newest first in a backfill and oldest last in live mail, so the time decides). One
 * statement for any number of events; a no-op for none.
 */
export async function recordContactEvents(db: Kysely<Database>, owner: ContactsOwner, events: readonly ContactEvent[]): Promise<void> {
  if (!events.length) return;
  const by = new Map<string, Aggregate>();
  for (const e of events) {
    const a = by.get(e.address) ?? { address: e.address, name: "", nameKey: "", nameAt: null, sent: 0, received: 0, lastSent: null, lastSeen: null };
    if (e.kind === "sent") {
      a.sent += 1;
      a.lastSent = later(a.lastSent, e.at);
    } else a.received += 1;
    a.lastSeen = later(a.lastSeen, e.at);
    if (e.name && (!a.nameAt || e.at > a.nameAt)) {
      a.name = e.name;
      a.nameKey = e.nameKey;
      a.nameAt = e.at;
    }
    by.set(e.address, a);
  }
  const rows = [...by.values()];
  await sql`
    insert into contacts (tenant_id, user_id, mailbox_id, address, name, name_key, name_at, sent_count, received_count, last_sent_at, last_seen_at)
    select ${owner.tenantId}::uuid, ${owner.userId}::uuid, ${owner.mailboxId}::uuid, u.address, u.name, u.name_key, u.name_at, u.sent, u.received, u.last_sent, u.last_seen
    from unnest(${rows.map((r) => r.address)}::text[], ${rows.map((r) => r.name)}::text[], ${rows.map((r) => r.nameKey)}::text[],
      ${rows.map((r) => r.nameAt?.toISOString() ?? null)}::timestamptz[], ${rows.map((r) => r.sent)}::int[], ${rows.map((r) => r.received)}::int[],
      ${rows.map((r) => r.lastSent?.toISOString() ?? null)}::timestamptz[], ${rows.map((r) => r.lastSeen?.toISOString() ?? null)}::timestamptz[])
      as u(address, name, name_key, name_at, sent, received, last_sent, last_seen)
    on conflict (mailbox_id, address) do update set
      sent_count = contacts.sent_count + excluded.sent_count,
      received_count = contacts.received_count + excluded.received_count,
      last_sent_at = greatest(contacts.last_sent_at, excluded.last_sent_at),
      last_seen_at = greatest(contacts.last_seen_at, excluded.last_seen_at),
      name = case when excluded.name <> '' and (contacts.name_at is null or excluded.name_at > contacts.name_at) then excluded.name else contacts.name end,
      name_key = case when excluded.name <> '' and (contacts.name_at is null or excluded.name_at > contacts.name_at) then excluded.name_key else contacts.name_key end,
      name_at = case when excluded.name <> '' and (contacts.name_at is null or excluded.name_at > contacts.name_at) then excluded.name_at else contacts.name_at end`.execute(db);
}
