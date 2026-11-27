import { sql, type Kysely } from "kysely";
import { DATAVALLIS_SERVER_ID, DEFAULT_TENANT_ID } from "../schema.js";

// TASK-006: preconfigured server profiles (ADR-012) and how an address finds one (explicit domain, then MX host).
// Expand-only. Seed: mail.datavallis.com for the default tenant (Owner, 2026-11-27: IMAP 993 TLS, SMTP 465 TLS,
// matched by MX host mail.datavallis.com only, no domain list).

const HOST = sql.raw(`'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'`);

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mail_servers (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      name text not null check (length(name) between 1 and 100),
      imap_host text not null check (length(imap_host) <= 253 and imap_host ~ ${HOST}),
      imap_port integer not null check (imap_port between 1 and 65535),
      imap_tls text not null check (imap_tls in ('implicit', 'starttls', 'none')),
      smtp_host text not null check (length(smtp_host) <= 253 and smtp_host ~ ${HOST}),
      smtp_port integer not null check (smtp_port between 1 and 65535),
      smtp_tls text not null check (smtp_tls in ('implicit', 'starttls', 'none')),
      status text not null default 'active' check (status in ('active', 'disabled')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      unique (tenant_id, name)
    )`.execute(db);

  // One row per domain or MX host; the primary key makes each value point at one profile per tenant.
  await sql`
    create table mail_server_matches (
      tenant_id uuid not null,
      kind text not null check (kind in ('domain', 'mx')),
      -- As normalizeHost produces them: at least two labels, last label not all digits (no IP literals).
      value text not null check (length(value) <= 253 and value ~ ${HOST} and value ~ '[.]' and value !~ '[.][0-9]+$'),
      mail_server_id uuid not null,
      primary key (tenant_id, kind, value),
      foreign key (tenant_id, mail_server_id) references mail_servers (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index mail_server_matches_server on mail_server_matches (mail_server_id)`.execute(db);

  await sql`
    insert into mail_servers (id, tenant_id, name, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls)
    values (${DATAVALLIS_SERVER_ID}, ${DEFAULT_TENANT_ID}, 'mail.datavallis.com',
            'mail.datavallis.com', 993, 'implicit', 'mail.datavallis.com', 465, 'implicit')`.execute(db);
  await sql`
    insert into mail_server_matches (tenant_id, kind, value, mail_server_id)
    values (${DEFAULT_TENANT_ID}, 'mx', 'mail.datavallis.com', ${DATAVALLIS_SERVER_ID})`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table mail_server_matches`.execute(db);
  await sql`drop table mail_servers`.execute(db);
}
