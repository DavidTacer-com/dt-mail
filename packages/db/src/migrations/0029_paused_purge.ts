import { sql, type Kysely } from "kysely";

// TASK-023-3 (ADR-048, Owner 2026-11-28): a further mailbox paused by a refused password (`auth_failed`) for 7 days has
// its cached mail purged; the row, credential and server stay so the user can type the new password and resync.
// `paused_at`: when it was paused (set by the worker, cleared when the mailbox is active again); rows paused before this
// migration count from now (their pause time was not recorded). `cache_purged_at`: the purge started. Expand-only.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes add column paused_at timestamptz`.execute(db);
  await sql`alter table mailboxes add column cache_purged_at timestamptz`.execute(db);
  await sql`update mailboxes set paused_at = now() where status = 'auth_failed'`.execute(db);
  await sql`create index mailboxes_paused on mailboxes (paused_at) where status = 'auth_failed' and cache_purged_at is null and not is_primary`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index mailboxes_paused`.execute(db);
  await sql`alter table mailboxes drop column cache_purged_at`.execute(db);
  await sql`alter table mailboxes drop column paused_at`.execute(db);
}
