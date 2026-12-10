import { sql, type Kysely } from "kysely";

// TASK-042c (ADR-076): a connected AI app (MCP) may send a draft it made, only with the grant's `mail.send` scope and the
// account's own switch on. Expand-only. Never edit after merge.
// - `users.mcp_send_enabled`: the account-level switch "Dovoli povezanim aplikacijam pošiljanje", off by default.
// - `outbox.mcp_grant_id`: the connected app that asked for this send (null: the user sent it in DT Mail). Its sends wait a
//   longer undo window; revoking the grant or its scope, or turning the switch off, cancels the ones still waiting.
// - `push_events` kind `app_send` with `outbox_id`: the notification "<app> bo poslal: <subject> — Razveljavi". Nothing of the
//   message is stored here: the dispatcher reads the subject from the draft when it sends.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users add column mcp_send_enabled boolean not null default false`.execute(db);
  await sql`alter table outbox add column mcp_grant_id uuid references oauth_grants (id) on delete set null`.execute(db);
  // Per-grant send limits and the cancel-on-revoke sweep.
  await sql`create index outbox_mcp_grant on outbox (mcp_grant_id, created_at) where mcp_grant_id is not null`.execute(db);
  await sql`alter table push_events add column outbox_id uuid`.execute(db);
  await sql`alter table push_events add constraint push_events_outbox_fk foreign key (tenant_id, outbox_id) references outbox (tenant_id, id) on delete cascade`.execute(db);
  await sql`alter table push_events drop constraint push_events_kind_check`.execute(db);
  await sql`alter table push_events add constraint push_events_kind_check check (kind in ('mail', 'test', 'app_send'))`.execute(db);
  await sql`alter table push_events add constraint push_events_app_send_outbox check ((kind = 'app_send') = (outbox_id is not null))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from push_events where kind = 'app_send'`.execute(db);
  await sql`alter table push_events drop constraint push_events_app_send_outbox`.execute(db);
  await sql`alter table push_events drop constraint push_events_kind_check`.execute(db);
  await sql`alter table push_events add constraint push_events_kind_check check (kind in ('mail', 'test'))`.execute(db);
  await sql`alter table push_events drop column outbox_id`.execute(db);
  await sql`alter table outbox drop column mcp_grant_id`.execute(db);
  await sql`alter table users drop column mcp_send_enabled`.execute(db);
}
