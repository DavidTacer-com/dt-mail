import { sql, type Kysely } from "kysely";

// TASK-009 envelope sync: one `messages` row per unique message of a mailbox, one `message_locations` row per
// (folder, UID) on the server. Never edit after merge.
//
// Like `folders`, `messages.mailbox_id` gets its FK to `mailboxes` when that table exists (stream A, TASK-007).
// Bodies, snippets (TASK-010) and threads (TASK-011) add columns later.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table messages (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      mailbox_id uuid not null,
      identity_key text not null check (length(identity_key) between 3 and 1100),
      message_id_hdr text check (length(message_id_hdr) between 1 and 998),
      in_reply_to text check (length(in_reply_to) between 1 and 998),
      "references" text[] not null default '{}',
      subject text,
      from_addrs jsonb not null default '[]'::jsonb check (jsonb_typeof(from_addrs) = 'array'),
      to_addrs jsonb not null default '[]'::jsonb check (jsonb_typeof(to_addrs) = 'array'),
      cc_addrs jsonb not null default '[]'::jsonb check (jsonb_typeof(cc_addrs) = 'array'),
      bcc_addrs jsonb not null default '[]'::jsonb check (jsonb_typeof(bcc_addrs) = 'array'),
      reply_to_addrs jsonb not null default '[]'::jsonb check (jsonb_typeof(reply_to_addrs) = 'array'),
      sent_at timestamptz,
      received_at timestamptz not null,
      size integer not null check (size >= 0),
      has_attachments boolean not null default false,
      seen boolean not null default false,
      flagged boolean not null default false,
      answered boolean not null default false,
      draft boolean not null default false,
      thread_id uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (mailbox_id, identity_key),
      unique (tenant_id, id)
    )`.execute(db);
  await sql`create index messages_mailbox_received on messages (mailbox_id, received_at desc)`.execute(db);
  await sql`comment on column messages.identity_key is 'm:<Message-ID> or h:<sha256 of date, from, subject, size> (architecture 4.5)'`.execute(
    db,
  );
  await sql`comment on column messages.seen is 'Derived from message_locations: seen in every location'`.execute(db);

  await sql`
    create table message_locations (
      folder_id uuid not null,
      uid bigint not null check (uid between 1 and 4294967295),
      tenant_id uuid not null,
      message_id uuid not null,
      modseq bigint check (modseq >= 0),
      seen boolean not null default false,
      flagged boolean not null default false,
      answered boolean not null default false,
      draft boolean not null default false,
      keywords text[] not null default '{}',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (folder_id, uid),
      foreign key (tenant_id, folder_id) references folders (tenant_id, id) on delete cascade,
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index message_locations_message on message_locations (message_id)`.execute(db);

  // Progress of the initial newest-to-oldest pass (resumable). `uidnext` / `highestmodseq` hold the values taken at
  // its start, so the incremental sync (TASK-012) continues from there.
  await sql`alter table folders add column initial_sync_floor bigint check (initial_sync_floor >= 1)`.execute(db);
  await sql`alter table folders add column initial_synced_at timestamptz`.execute(db);
  await sql`comment on column folders.initial_sync_floor is 'Lowest UID stored by the initial pass; UIDs below it are still to fetch'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table folders drop column initial_synced_at`.execute(db);
  await sql`alter table folders drop column initial_sync_floor`.execute(db);
  await sql`drop table message_locations`.execute(db);
  await sql`drop table messages`.execute(db);
}
