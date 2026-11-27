import { sql, type Kysely } from "kysely";

// TASK-005: envelope-encrypted secrets (ADR-007). Only sealed values; the master keys never reach the database.
// Expand-only.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table credentials (
      id uuid primary key,
      tenant_id uuid not null references tenants (id) on delete restrict,
      user_id uuid,
      purpose text not null check (purpose in ('mailbox_password', 'ai_api_key')),
      key_version integer not null check (key_version between 1 and 99999),
      wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
      nonce bytea not null check (octet_length(nonce) = 12),
      ciphertext bytea not null check (octet_length(ciphertext) between 17 and 4112),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index credentials_key_version on credentials (key_version)`.execute(db);
  await sql`create index credentials_user_id on credentials (user_id)`.execute(db);
  await sql`comment on table credentials is 'Sealed secrets (AES-256-GCM, DEK wrapped by a master key outside the database)'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table credentials`.execute(db);
}
