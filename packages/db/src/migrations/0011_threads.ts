import { sql, type Kysely } from "kysely";

// TASK-011 threading: `threads` (denormalised for the list) and `thread_refs` (every Message-ID a thread has seen, so a
// reply that arrives before its parent still finds the conversation). Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table threads (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      mailbox_id uuid not null,
      -- Capped at 500 UTF-8 bytes by the worker: a btree entry must stay below 2704 bytes (review round 1).
      subject_norm text not null default '' check (octet_length(subject_norm) <= 500),
      first_message_at timestamptz,
      last_message_at timestamptz,
      message_count integer not null default 0 check (message_count >= 0),
      unread_count integer not null default 0 check (unread_count >= 0 and unread_count <= message_count),
      has_attachments boolean not null default false,
      flagged boolean not null default false,
      participants jsonb not null default '[]'::jsonb check (jsonb_typeof(participants) = 'array'),
      snippet text check (length(snippet) <= 300),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index threads_mailbox_last on threads (mailbox_id, last_message_at desc)`.execute(db);
  await sql`create index threads_subject on threads (mailbox_id, subject_norm, last_message_at) where subject_norm <> ''`.execute(db);

  await sql`
    create table thread_refs (
      mailbox_id uuid not null,
      ref_id text not null check (length(ref_id) between 1 and 998),
      tenant_id uuid not null,
      thread_id uuid not null,
      primary key (mailbox_id, ref_id),
      foreign key (tenant_id, thread_id) references threads (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index thread_refs_thread on thread_refs (thread_id)`.execute(db);

  await sql`
    alter table messages add constraint messages_thread_fk
      foreign key (tenant_id, thread_id) references threads (tenant_id, id) on delete set null (thread_id)`.execute(db);
  await sql`create index messages_thread on messages (thread_id)`.execute(db);
  await sql`create index messages_unthreaded on messages (mailbox_id, received_at) where thread_id is null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_unthreaded`.execute(db);
  await sql`drop index messages_thread`.execute(db);
  await sql`alter table messages drop constraint messages_thread_fk`.execute(db);
  await sql`drop table thread_refs`.execute(db);
  await sql`drop table threads`.execute(db);
}
