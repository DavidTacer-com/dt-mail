import { sql, type Kysely } from "kysely";

// TASK-010 bodies: text and sanitised HTML in Postgres for the beta (no object storage yet, ADR-016), attachment
// metadata only (contents are fetched from IMAP on demand, ADR-011). Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column snippet text check (length(snippet) <= 300)`.execute(db);
  await sql`
    alter table messages add column body_state text not null default 'pending'
      check (body_state in ('pending', 'fetched', 'failed'))`.execute(db);
  await sql`alter table messages add column body_error text check (length(body_error) <= 100)`.execute(db);
  await sql`alter table messages add column body_attempts smallint not null default 0 check (body_attempts >= 0)`.execute(db);
  await sql`comment on column messages.body_state is 'pending: not fetched yet (eager for 90 days, lazy beyond, ADR-011)'`.execute(db);
  // Eager body fetch picks the newest pending messages of a mailbox.
  await sql`create index messages_body_pending on messages (mailbox_id, received_at desc) where body_state = 'pending'`.execute(db);

  await sql`
    create table message_bodies (
      message_id uuid primary key,
      tenant_id uuid not null,
      text_body text,
      html_body text,
      remote_images integer not null default 0 check (remote_images >= 0),
      truncated boolean not null default false,
      fetched_at timestamptz not null default now(),
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`comment on column message_bodies.html_body is 'Sanitised server-side (sanitize-html); remote images moved to data-dt-src'`.execute(db);

  await sql`
    create table attachments (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      message_id uuid not null,
      part_id text not null check (part_id ~ '^[0-9]+([.][0-9]+)*$'),
      filename text check (length(filename) <= 1000),
      mime text not null check (length(mime) between 3 and 255),
      size bigint not null check (size >= 0),
      content_id text check (length(content_id) <= 998),
      inline boolean not null default false,
      storage_key text,
      unique (message_id, part_id),
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`comment on column attachments.storage_key is 'Null: not stored; fetched from IMAP by part_id on demand'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table attachments`.execute(db);
  await sql`drop table message_bodies`.execute(db);
  await sql`drop index messages_body_pending`.execute(db);
  await sql`alter table messages drop column body_attempts`.execute(db);
  await sql`alter table messages drop column body_error`.execute(db);
  await sql`alter table messages drop column body_state`.execute(db);
  await sql`alter table messages drop column snippet`.execute(db);
}
