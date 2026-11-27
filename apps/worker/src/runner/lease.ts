import { sql, type Database, type Kysely } from "@dt-mail/db";

// Mailbox ownership (TASK-012-2, architecture §4.1, ADR-029): a worker owns a mailbox while its `mailbox_leases` row has
// not expired; it renews the row by heartbeat. A worker that dies stops renewing and another one takes the mailbox
// once the lease expired. Every writer is idempotent and takes the database locks of sync-engine.md, so the short
// overlap a stalled process can cause (renewal missed, then resumed) does double work, never damage.

export const LEASE_TTL_MS = 60_000;

/**
 * Takes up to `max` active mailboxes that nobody owns (no lease, or an expired one) and returns their ids. Two workers
 * racing for the same mailbox: the row lock of the upsert lets exactly one win.
 */
export async function acquireLeases(db: Kysely<Database>, owner: string, options: { max: number; ttlMs?: number }): Promise<string[]> {
  if (options.max <= 0) return [];
  const ttl = (options.ttlMs ?? LEASE_TTL_MS) / 1000;
  const rows = await sql<{ mailbox_id: string }>`
    insert into mailbox_leases (mailbox_id, tenant_id, owner, expires_at)
    select m.id, m.tenant_id, ${owner}, now() + make_interval(secs => ${ttl})
    from mailboxes m
    where m.status = 'active'
      and not exists (select 1 from mailbox_leases l where l.mailbox_id = m.id and l.expires_at > now())
    order by m.created_at, m.id
    limit ${options.max}
    on conflict (mailbox_id) do update set owner = excluded.owner, acquired_at = now(), expires_at = excluded.expires_at
      where mailbox_leases.expires_at <= now()
    returning mailbox_id`.execute(db);
  return rows.rows.map((r) => r.mailbox_id);
}

/**
 * Extends this worker's leases; returns the mailboxes it still owns. A lease taken over meanwhile has another owner and
 * is not returned; one that expired but nobody took is simply renewed (a short stall does not drop every mailbox).
 */
export async function renewLeases(db: Kysely<Database>, owner: string, ttlMs: number = LEASE_TTL_MS): Promise<string[]> {
  const rows = await db
    .updateTable("mailbox_leases")
    .set({ expires_at: sql<Date>`now() + make_interval(secs => ${ttlMs / 1000})` })
    .where("owner", "=", owner)
    .returning("mailbox_id")
    .execute();
  return rows.map((r) => r.mailbox_id);
}

/** Gives leases back (shutdown, a mailbox that went `auth_failed`), so another worker can start at once. */
export async function releaseLeases(db: Kysely<Database>, owner: string, mailboxIds?: readonly string[]): Promise<void> {
  let q = db.deleteFrom("mailbox_leases").where("owner", "=", owner);
  if (mailboxIds) {
    if (!mailboxIds.length) return;
    q = q.where("mailbox_id", "in", [...mailboxIds]);
  }
  await q.execute();
}
