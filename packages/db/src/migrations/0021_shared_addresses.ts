import { sql, type Kysely } from "kysely";

// TASK-007c (ADR-037, Owner 2026-11-28: "sign-in always works"): an address may be one account's primary (sign-in)
// mailbox and other accounts' further mailboxes at the same time. Only primaries stay unique per tenant;
// `mailboxes_user_address` (0020) keeps one row per address per user. `is_primary` mirrors users.primary_mailbox_id
// (set once, when sign-in creates the account) so the database can enforce it. Small table: plain index builds.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes add column is_primary boolean not null default false`.execute(db);
  await sql`update mailboxes m set is_primary = true from users u where u.primary_mailbox_id = m.id`.execute(db);
  await sql`drop index mailboxes_tenant_address`.execute(db);
  await sql`create unique index mailboxes_tenant_primary_address on mailboxes (tenant_id, lower(address)) where is_primary`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Fails while an address is shared by several accounts: the old rule cannot hold such data.
  await sql`drop index mailboxes_tenant_primary_address`.execute(db);
  await sql`create unique index mailboxes_tenant_address on mailboxes (tenant_id, lower(address)) where not manual`.execute(db);
  await sql`alter table mailboxes drop column is_primary`.execute(db);
}
