import { compareContacts, contactKey, isAutomatedAddress, rankContact } from "@dt-mail/core";
import { sql, type Database, type Kysely } from "@dt-mail/db";

// Recipient suggestions (TASK-039, ADR-055). The rows are the caller's own `contacts` (one per mailbox and address);
// matching and filtering run in SQL over those few thousand rows, the ranking in `@dt-mail/core` over the matches.

/** Matching rows ranked per request; the most recently active ones when more match (a single letter in a big address book). */
export const SUGGEST_CANDIDATES = 2000;

export interface Suggestion {
  address: string;
  name: string | null;
}

/** `value` as a LIKE prefix pattern (metacharacters escaped). */
const likePrefix = (value: string) => `${value.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * Suggestions for what the user typed. `mailboxIds` are the caller's mailboxes (`scopeOf`: a mailbox being removed is
 * not in them); `self` their own addresses (never suggested). An address that looks automated is left out unless the user
 * has sent to it. Already-added recipients are filtered by the client.
 */
export async function suggestContacts(
  db: Kysely<Database>,
  p: { tenantId: string; userId: string; mailboxIds: readonly string[]; self: ReadonlySet<string>; q: string; limit: number; now?: Date },
): Promise<Suggestion[]> {
  const addressPart = p.q.trim().toLowerCase();
  const wordPart = contactKey(p.q);
  if (!addressPart || !p.mailboxIds.length) return [];
  const byAddress = likePrefix(addressPart);
  // The start of any word of the name: a space is put before the key, so the first word needs no special case.
  const nameWord = wordPart ? `%${likePrefix(` ${wordPart}`)}` : null;
  // Step 1: the matching addresses with their counts, no names yet (grouping with ordered name aggregates is the slow
  // part on a short query that matches thousands of rows). Step 2: the names of the few that are returned.
  const rows = await sql<{ address: string; sent: number; received: number; last_sent: Date | null; last_seen: Date | null }>`
    select c.address, sum(c.sent_count)::int as sent, sum(c.received_count)::int as received, max(c.last_sent_at) as last_sent, max(c.last_seen_at) as last_seen
    from contacts c
    where c.tenant_id = ${p.tenantId} and c.user_id = ${p.userId} and c.mailbox_id = any(${[...p.mailboxIds]}::uuid[])
      and (c.address like ${byAddress}
        ${nameWord ? sql`or (' ' || c.name_key) like ${nameWord}` : sql``})
      and c.address <> all(${[...p.self]}::text[])
    group by c.address
    order by greatest(max(c.last_sent_at), max(c.last_seen_at)) desc nulls last, c.address
    limit ${SUGGEST_CANDIDATES}`.execute(db);
  const now = p.now ?? new Date();
  const top = rows.rows
    // Automated senders only when the user has sent to them (the list is in core, ADR-055).
    .filter((r) => r.sent > 0 || !isAutomatedAddress(r.address))
    .map((r) => ({
      address: r.address,
      rank: rankContact({ sentCount: r.sent, receivedCount: r.received, lastSentAt: r.last_sent, lastSeenAt: r.last_seen }, now),
    }))
    .sort(compareContacts)
    .slice(0, p.limit);
  if (!top.length) return [];
  const named = await db
    .selectFrom("contacts")
    .select(["address", "name"])
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .where("mailbox_id", "in", [...p.mailboxIds])
    .where("address", "in", top.map((t) => t.address))
    .where("name", "<>", "")
    .orderBy("name_at", "desc")
    .execute();
  // The newest name wins (rows come newest first).
  const names = new Map<string, string>();
  for (const n of named) if (!names.has(n.address)) names.set(n.address, n.name);
  return top.map((t) => ({ address: t.address, name: names.get(t.address) ?? null }));
}
