import { sql, type Kysely } from "kysely";
import { DEFAULT_TENANT_ID } from "../schema.js";

// TASK-004 baseline. Never edit after merge; add a new migration instead (docs/technical/database.md).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table tenants (
      id uuid primary key default gen_random_uuid(),
      name text not null check (length(name) between 1 and 200),
      slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
      primary_domain text unique check (primary_domain = lower(primary_domain)),
      is_default boolean not null default false,
      theme jsonb not null default '{}'::jsonb,
      status text not null default 'active' check (status in ('active', 'suspended')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);
  await sql`create unique index tenants_one_default on tenants (is_default) where is_default`.execute(db);

  await sql`
    create table users (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      primary_mailbox_id uuid,
      locale text not null default 'sl' check (locale in ('sl', 'en')),
      status text not null default 'active' check (status in ('active', 'suspended')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id)
    )`.execute(db);

  await sql`
    create table sessions (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      token_hash bytea not null unique check (octet_length(token_hash) = 32),
      user_agent text check (length(user_agent) <= 512),
      created_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      expires_at timestamptz not null,
      revoked_at timestamptz,
      check (expires_at > created_at),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index sessions_user_id on sessions (user_id)`.execute(db);

  await sql`
    create table audit_log (
      id bigint generated always as identity primary key,
      tenant_id uuid not null references tenants (id) on delete restrict,
      user_id uuid,
      action text not null check (action ~ '^[a-z]+([.][a-z_]+)+$'),
      target text check (length(target) <= 200),
      at timestamptz not null default now(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete set null (user_id)
    )`.execute(db);
  await sql`create index audit_log_tenant_at on audit_log (tenant_id, at desc)`.execute(db);
  await sql`comment on column audit_log.target is 'Entity reference such as user:<uuid>; never a mail address or content'`.execute(
    db,
  );

  await sql`
    insert into tenants (id, name, slug, primary_domain, is_default)
    values (${DEFAULT_TENANT_ID}, 'DT Mail', 'dt', 'dtmail.davidtacer.com', true)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table audit_log`.execute(db);
  await sql`drop table sessions`.execute(db);
  await sql`drop table users`.execute(db);
  await sql`drop table tenants`.execute(db);
}
