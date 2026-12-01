import { sql, type Kysely } from "kysely";

// TASK-042-2 (ADR-068). Expand-only. Never edit after merge.
// - `mcp_usage`: one row per MCP tool call: ids, tool name, outcome, result count and duration — never arguments, results,
//   content, addresses or subjects. Audit trail and the source of the per-grant rate limits; rows older than 90 days are
//   deleted. Goes with the user (cascade); a revoked grant keeps its rows (audit) until they age out.
// - `drafts.mcp_grant_id`: the connected app that created a draft (042-3: it may update or discard only its own drafts).
//   Null for drafts made in the app; set null when the grant row goes.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mcp_usage (
      id bigint generated always as identity primary key,
      tenant_id uuid not null,
      user_id uuid not null,
      grant_id uuid not null,
      tool text not null check (tool ~ '^[a-z_]{1,64}$'),
      outcome text not null check (outcome in ('ok', 'error', 'rate_limited', 'forbidden')),
      result_count integer not null default 0 check (result_count >= 0),
      duration_ms integer not null default 0 check (duration_ms >= 0),
      created_at timestamptz not null default now(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index mcp_usage_grant on mcp_usage (grant_id, created_at)`.execute(db);
  await sql`create index mcp_usage_created on mcp_usage (created_at)`.execute(db);
  await sql`alter table drafts add column mcp_grant_id uuid references oauth_grants (id) on delete set null`.execute(db);
  await sql`create index drafts_mcp_grant on drafts (mcp_grant_id) where mcp_grant_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table drafts drop column mcp_grant_id`.execute(db);
  await sql`drop table mcp_usage`.execute(db);
}
