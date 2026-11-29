import { sql, type Kysely } from "kysely";

// TASK-023-2 (ADR-046): removing a further mailbox. The api marks the row `removing` (hidden at once, never synced
// again), deletes its credential right away (so `credential_id` may be null now) and the worker purges the cached data
// in batches; the purge also deletes the change records of the removed entities, by entity id per user (new index).
// Expand-only: a wider status check, a dropped not-null, an index. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes drop constraint mailboxes_status_check`.execute(db);
  await sql`alter table mailboxes add constraint mailboxes_status_check check (status in ('active', 'auth_failed', 'removing'))`.execute(db);
  await sql`alter table mailboxes alter column credential_id drop not null`.execute(db);
  // A removing mailbox has no credential; every other one has.
  await sql`alter table mailboxes add constraint mailboxes_credential_check check (credential_id is not null or status = 'removing')`.execute(db);
  await sql`create index changes_user_entity on changes (user_id, entity_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Fails while a mailbox is still being removed: finish the purge first (the worker does it within seconds).
  await sql`drop index changes_user_entity`.execute(db);
  await sql`alter table mailboxes drop constraint mailboxes_credential_check`.execute(db);
  await sql`alter table mailboxes alter column credential_id set not null`.execute(db);
  await sql`alter table mailboxes drop constraint mailboxes_status_check`.execute(db);
  await sql`alter table mailboxes add constraint mailboxes_status_check check (status in ('active', 'auth_failed'))`.execute(db);
}
