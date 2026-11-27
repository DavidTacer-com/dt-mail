import { sql, type Kysely } from "kysely";

// TASK-004b-2: stored outcomes of mutating requests sent with an Idempotency-Key (ADR-013, ADR-022). Expand-only.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table idempotency_keys (
      tenant_id uuid not null references tenants (id) on delete cascade,
      principal text not null check (principal ~ '^(anonymous|user:[0-9a-f-]{36})$'),
      key text not null check (key ~ '^[ -~]{1,255}$'),
      method text not null check (method in ('POST', 'PUT', 'PATCH', 'DELETE')),
      route text not null check (length(route) between 1 and 300),
      request_hash bytea not null check (octet_length(request_hash) = 32),
      state text not null default 'in_progress' check (state in ('in_progress', 'completed')),
      response_status smallint check (response_status between 100 and 499),
      response_body json,
      created_at timestamptz not null default now(),
      expires_at timestamptz not null default now() + interval '24 hours',
      primary key (tenant_id, principal, key),
      check (state = 'in_progress' or response_status is not null),
      check (expires_at > created_at)
    )`.execute(db);
  await sql`create index idempotency_keys_expires_at on idempotency_keys (expires_at)`.execute(db);
  await sql`comment on column idempotency_keys.response_body is 'Response as sent (json keeps key order, so a replay is identical). May contain personal data: 24 h retention, never logged'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table idempotency_keys`.execute(db);
}
