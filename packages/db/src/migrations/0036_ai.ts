import { sql, type Kysely } from "kysely";

// TASK-026-1 AI gateway (ADR-014, ADR-059). Expand-only: two new tables. Never edit after merge.
// - `ai_settings`: one row per tenant (user_id null) and per user. `mode` on a user row null = follow the tenant row;
//   no row at all = off (the default; the Owner decided that each user turns AI on). The BYOK key is a `credentials` row
//   (purpose 'ai_api_key', sealed by the vault); here only its id and last four characters for display.
//   `managed_allowed` is the platform admin flag for the managed plan; `managed_monthly_tokens` overrides the
//   configured monthly quota (null = config default).
// - `ai_usage`: one row per provider call (and per key check). Ids, model, token counts, mode and outcome only: never a
//   prompt, a completion or mail content. Also the source of the per-user rate limit and the managed quota.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ai_settings (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      user_id uuid,
      mode text check (mode in ('off', 'byok', 'managed')),
      provider text not null default 'anthropic' check (provider in ('anthropic')),
      credential_id uuid,
      key_last4 text check (length(key_last4) = 4),
      managed_allowed boolean not null default false,
      managed_monthly_tokens bigint check (managed_monthly_tokens > 0),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check (user_id is not null or mode is not null),
      check ((credential_id is null) = (key_last4 is null)),
      unique nulls not distinct (tenant_id, user_id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, credential_id) references credentials (tenant_id, id)
    )`.execute(db);
  await sql`create index ai_settings_credential on ai_settings (credential_id) where credential_id is not null`.execute(db);

  await sql`
    create table ai_usage (
      id bigint generated always as identity primary key,
      tenant_id uuid not null,
      user_id uuid not null,
      feature text not null check (feature ~ '^[a-z][a-z0-9_]{0,39}$'),
      provider text not null check (length(provider) <= 40),
      model text not null check (length(model) <= 100),
      mode text not null check (mode in ('byok', 'managed')),
      input_tokens integer not null default 0 check (input_tokens >= 0),
      output_tokens integer not null default 0 check (output_tokens >= 0),
      outcome text not null default 'pending' check (outcome in ('pending', 'ok', 'error')),
      error_code text check (length(error_code) <= 40),
      created_at timestamptz not null default clock_timestamp(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index ai_usage_user on ai_usage (tenant_id, user_id, created_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table ai_usage`.execute(db);
  await sql`drop table ai_settings`.execute(db);
}
