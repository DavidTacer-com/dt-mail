import { sql, type Kysely } from "kysely";

// TASK-042-1 (ADR-068). Expand-only: five new tables. Never edit after merge.
// dt-mail as the OAuth 2.1 authorization server of its MCP endpoint. Public clients only (no secrets), PKCE S256 only.
// - `oauth_clients`: registered by DCR (`client_id` random) or known by a Client ID Metadata Document (`client_id` = its
//   https URL, `metadata_expires_at` = end of its cache time). `client_name` is null when the client gave none. `registered_ip_hash` (hashed, never the IP) limits DCR per address.
// - `oauth_requests`: an authorisation waiting for the user's consent (10 minutes); `id_hash` of an opaque id in the
//   consent URL. `user_id` is set by the first signed-in user who opens it; nobody else can see or decide it.
// - `oauth_grants`: a connected app (what "Povezane aplikacije" lists and revokes): user, client, approved scopes.
// - `oauth_codes`: authorization codes (60 s, single use), bound to grant, redirect URI, PKCE challenge and resource.
// - `oauth_tokens`: access and refresh tokens of a grant, stored as SHA-256 with their own hash domains (ADR-068).
// Everything of a user goes with the user (FK cascade); a client goes with its tenant only by explicit cleanup.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table oauth_clients (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete cascade,
      client_id text not null check (length(client_id) between 1 and 2000),
      kind text not null check (kind in ('dcr', 'cimd')),
      client_name text check (length(client_name) between 1 and 100),
      application_type text not null default 'web' check (application_type in ('web', 'native')),
      redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
      registered_ip_hash bytea,
      metadata_expires_at timestamptz,
      created_at timestamptz not null default now(),
      last_used_at timestamptz,
      unique (tenant_id, client_id),
      unique (tenant_id, id)
    )`.execute(db);
  await sql`create index oauth_clients_ip on oauth_clients (tenant_id, registered_ip_hash, created_at) where registered_ip_hash is not null`.execute(db);

  await sql`
    create table oauth_requests (
      id uuid primary key default gen_random_uuid(),
      id_hash bytea not null unique,
      tenant_id uuid not null,
      client_id uuid not null,
      redirect_uri text not null check (length(redirect_uri) <= 2000),
      scopes text[] not null,
      state text check (length(state) <= 500),
      code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
      resource text not null,
      user_id uuid,
      expires_at timestamptz not null,
      created_at timestamptz not null default now(),
      foreign key (tenant_id, client_id) references oauth_clients (tenant_id, id) on delete cascade,
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index oauth_requests_expires on oauth_requests (expires_at)`.execute(db);

  await sql`
    create table oauth_grants (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      client_id uuid not null,
      client_name text check (length(client_name) between 1 and 100),
      redirect_host text not null check (length(redirect_host) <= 300),
      scopes text[] not null check (cardinality(scopes) >= 1),
      created_at timestamptz not null default now(),
      last_used_at timestamptz,
      revoked_at timestamptz,
      revoked_reason text check (revoked_reason in ('user', 'token_reuse', 'code_reuse', 'user_disabled', 'expired')),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, client_id) references oauth_clients (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index oauth_grants_user on oauth_grants (tenant_id, user_id) where revoked_at is null`.execute(db);
  await sql`create index oauth_grants_client on oauth_grants (client_id)`.execute(db);

  await sql`
    create table oauth_codes (
      code_hash bytea primary key,
      tenant_id uuid not null,
      grant_id uuid not null,
      redirect_uri text not null,
      code_challenge text not null,
      resource text not null,
      expires_at timestamptz not null,
      used_at timestamptz,
      foreign key (tenant_id, grant_id) references oauth_grants (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index oauth_codes_grant on oauth_codes (grant_id)`.execute(db);

  await sql`
    create table oauth_tokens (
      token_hash bytea primary key,
      tenant_id uuid not null,
      grant_id uuid not null,
      kind text not null check (kind in ('access', 'refresh')),
      scopes text[] not null,
      resource text not null,
      expires_at timestamptz not null,
      created_at timestamptz not null default now(),
      rotated_at timestamptz,
      revoked_at timestamptz,
      foreign key (tenant_id, grant_id) references oauth_grants (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index oauth_tokens_grant on oauth_tokens (grant_id)`.execute(db);
  await sql`create index oauth_tokens_expires on oauth_tokens (expires_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table oauth_tokens`.execute(db);
  await sql`drop table oauth_codes`.execute(db);
  await sql`drop table oauth_grants`.execute(db);
  await sql`drop table oauth_requests`.execute(db);
  await sql`drop table oauth_clients`.execute(db);
}
