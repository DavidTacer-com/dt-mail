import { sql, type Kysely } from "kysely";

// TASK-007b: further mailboxes. Manual server settings are a `mail_servers` row of kind `manual` that belongs to one
// mailbox and is never matched by domain or MX. Addresses on preconfigured servers stay unique per tenant (they are
// sign-in identities, ADR-012); an address on a manual server is unique per user only, so nobody can block the real
// owner by attaching their address through a server of their own. Failed attempts of mailbox adds are also counted per
// user. Small tables: plain index builds. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mail_servers add column kind text not null default 'preconfigured' check (kind in ('preconfigured', 'manual'))`.execute(db);

  await sql`alter table mailboxes add column manual boolean not null default false`.execute(db);
  await sql`drop index mailboxes_tenant_address`.execute(db);
  await sql`create unique index mailboxes_tenant_address on mailboxes (tenant_id, lower(address)) where not manual`.execute(db);
  await sql`create unique index mailboxes_user_address on mailboxes (tenant_id, user_id, lower(address))`.execute(db);

  await sql`alter table auth_attempts drop constraint auth_attempts_scope_check`.execute(db);
  await sql`alter table auth_attempts add constraint auth_attempts_scope_check check (scope in ('address', 'ip', 'user'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from auth_attempts where scope = 'user'`.execute(db);
  await sql`alter table auth_attempts drop constraint auth_attempts_scope_check`.execute(db);
  await sql`alter table auth_attempts add constraint auth_attempts_scope_check check (scope in ('address', 'ip'))`.execute(db);
  await sql`drop index mailboxes_user_address`.execute(db);
  await sql`drop index mailboxes_tenant_address`.execute(db);
  await sql`create unique index mailboxes_tenant_address on mailboxes (tenant_id, lower(address))`.execute(db);
  await sql`alter table mailboxes drop column manual`.execute(db);
  await sql`alter table mail_servers drop column kind`.execute(db);
}
