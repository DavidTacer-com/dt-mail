import { sql, type Kysely } from "kysely";

// TASK-042b (ADR-071, amends ADR-068). Expand-only. Never edit after merge.
// A Client ID Metadata Document may name `private_key_jwt` client authentication (RFC 7523 §2.2, OIDC Core §9), as
// ChatGPT's does. The client then proves itself at the token endpoint with a JWT signed by a key from its `jwks_uri`.
// - `oauth_clients.token_endpoint_auth_method`: `none` (public client, every existing row) or `private_key_jwt` (CIMD
//   only, with a `jwks_uri`). `token_endpoint_auth_signing_alg`: the document's declared alg (RS256 | ES256) or null.
// - `oauth_assertion_jtis`: the `jti` of every accepted client assertion, hashed, kept until the assertion's expiry, so an
//   assertion is single use. Goes with its client.
// Code before this migration never reads the new columns; their defaults keep it working (expand only).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table oauth_clients
      add column token_endpoint_auth_method text not null default 'none' check (token_endpoint_auth_method in ('none', 'private_key_jwt')),
      add column jwks_uri text check (length(jwks_uri) between 9 and 2000),
      add column token_endpoint_auth_signing_alg text check (token_endpoint_auth_signing_alg in ('RS256', 'ES256')),
      add constraint oauth_clients_private_key_jwt check (
        token_endpoint_auth_method = 'none' or (kind = 'cimd' and jwks_uri is not null)
      )`.execute(db);

  await sql`
    create table oauth_assertion_jtis (
      tenant_id uuid not null,
      client_id uuid not null,
      jti_hash bytea not null,
      expires_at timestamptz not null,
      primary key (client_id, jti_hash),
      foreign key (tenant_id, client_id) references oauth_clients (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index oauth_assertion_jtis_expires on oauth_assertion_jtis (expires_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table oauth_assertion_jtis`.execute(db);
  await sql`
    alter table oauth_clients
      drop constraint oauth_clients_private_key_jwt,
      drop column token_endpoint_auth_signing_alg,
      drop column jwks_uri,
      drop column token_endpoint_auth_method`.execute(db);
}
