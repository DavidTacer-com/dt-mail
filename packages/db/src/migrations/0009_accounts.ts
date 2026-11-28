import { sql, type Kysely } from "kysely";

// TASK-007: mailboxes, devices, sign-in attempts; foreign keys that stream B's tables waited for (folders, messages,
// users.primary_mailbox_id); session columns for devices and the absolute lifetime. Expand-only: new tables, new
// nullable columns, new constraints on columns no released code writes inconsistently.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mailboxes (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      -- Canonical address (local part as typed, normalized domain); personal data, never logged.
      address text not null check (length(address) between 3 and 254),
      mail_server_id uuid not null,
      -- IMAP/SMTP login name (the address for preconfigured servers).
      username text not null check (length(username) between 1 and 254),
      credential_id uuid not null,
      display_name text check (length(display_name) <= 200),
      -- auth_failed: the server refused the stored password (set by sync, cleared by the next sign-in, ADR-012).
      status text not null default 'active' check (status in ('active', 'auth_failed')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mail_server_id) references mail_servers (tenant_id, id) on delete restrict,
      foreign key (tenant_id, credential_id) references credentials (tenant_id, id) on delete restrict
    )`.execute(db);
  await sql`create index mailboxes_user on mailboxes (user_id)`.execute(db);
  // One mailbox per address per tenant, whatever the case: a second user cannot attach someone's address.
  await sql`create unique index mailboxes_tenant_address on mailboxes (tenant_id, lower(address))`.execute(db);

  await sql`alter table users add foreign key (tenant_id, primary_mailbox_id) references mailboxes (tenant_id, id) on delete set null (primary_mailbox_id)`.execute(db);
  await sql`alter table folders add foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade`.execute(db);
  await sql`alter table messages add foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade`.execute(db);

  await sql`
    create table devices (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      name text not null check (length(name) between 1 and 100),
      platform text not null check (platform in ('web', 'ios', 'android', 'macos', 'windows', 'linux', 'other')),
      created_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      revoked_at timestamptz,
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index devices_user on devices (user_id)`.execute(db);

  await sql`alter table sessions add column device_id uuid`.execute(db);
  await sql`alter table sessions add foreign key (tenant_id, device_id) references devices (tenant_id, id) on delete cascade`.execute(db);
  // Sliding sessions (expires_at moves on use) never outlive this.
  await sql`alter table sessions add column max_expires_at timestamptz`.execute(db);
  await sql`alter table sessions add check (max_expires_at is null or max_expires_at >= expires_at)`.execute(db);
  await sql`create index sessions_device on sessions (device_id)`.execute(db);

  // Failed sign-ins for rate limiting. key_hash = SHA-256 of the normalized address or of the client IP: the
  // address and the IP themselves are never stored.
  await sql`
    create table auth_attempts (
      id bigint generated always as identity primary key,
      tenant_id uuid not null references tenants (id) on delete cascade,
      scope text not null check (scope in ('address', 'ip')),
      key_hash bytea not null check (octet_length(key_hash) = 32),
      at timestamptz not null default now()
    )`.execute(db);
  await sql`create index auth_attempts_key on auth_attempts (tenant_id, scope, key_hash, at)`.execute(db);
  await sql`create index auth_attempts_at on auth_attempts (at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table auth_attempts`.execute(db);
  await sql`drop index sessions_device`.execute(db);
  await sql`alter table sessions drop column max_expires_at`.execute(db);
  await sql`alter table sessions drop column device_id`.execute(db);
  await sql`drop table devices`.execute(db);
  await sql`alter table messages drop constraint messages_tenant_id_mailbox_id_fkey`.execute(db);
  await sql`alter table folders drop constraint folders_tenant_id_mailbox_id_fkey`.execute(db);
  await sql`alter table users drop constraint users_tenant_id_primary_mailbox_id_fkey`.execute(db);
  await sql`drop table mailboxes`.execute(db);
}
