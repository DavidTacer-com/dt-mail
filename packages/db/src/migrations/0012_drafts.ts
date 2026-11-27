import { sql, type Kysely } from "kysely";

// TASK-018: composer drafts and uploads (stream A), and the generic mail job table (`mail_jobs`): IMAP write-backs
// queued by the api in the transaction of the data change and run by the worker (drafts now, flags/move/delete by
// stream B later). Expand-only. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table uploads (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      filename text not null check (length(filename) between 1 and 255),
      mime text not null check (length(mime) between 3 and 255),
      size integer not null check (size between 0 and 26214400),
      -- Bytes in Postgres for the beta (like message bodies, ADR-025); object storage comes with attachment caching.
      content bytea not null,
      created_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index uploads_user on uploads (user_id, created_at)`.execute(db);

  await sql`
    create table drafts (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      version integer not null default 1 check (version >= 1),
      reply_to_message_id uuid,
      forward_of_message_id uuid,
      -- [{ name, address }]; personal data, never logged.
      to_addrs jsonb not null default '[]',
      cc_addrs jsonb not null default '[]',
      bcc_addrs jsonb not null default '[]',
      subject text not null default '' check (length(subject) <= 998),
      -- Sanitised server-side (ADR-025) before it is stored.
      html text not null default '' check (length(html) <= 2000000),
      text text not null default '' check (length(text) <= 1000000),
      attachment_ids uuid[] not null default '{}' check (cardinality(attachment_ids) <= 50),
      -- Set by DELETE; the row stays until the worker has removed the IMAP copy (draft.remove job).
      deleted_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, reply_to_message_id) references messages (tenant_id, id) on delete set null (reply_to_message_id),
      foreign key (tenant_id, forward_of_message_id) references messages (tenant_id, id) on delete set null (forward_of_message_id)
    )`.execute(db);
  await sql`create index drafts_user on drafts (user_id, updated_at desc) where deleted_at is null`.execute(db);

  await sql`
    create table mail_jobs (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      mailbox_id uuid not null,
      -- 'draft.append', 'draft.remove'; stream B adds its write-back kinds (TASK-013).
      kind text not null check (kind ~ '^[a-z]+([.][a-z_]+)+$' and length(kind) <= 64),
      payload jsonb not null default '{}',
      -- Debounce: at most one queued job per (mailbox, dedupe_key); a running one does not block the next.
      dedupe_key text check (length(dedupe_key) <= 200),
      state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed')),
      attempts integer not null default 0 check (attempts >= 0),
      run_after timestamptz not null default now(),
      last_error_code text check (length(last_error_code) <= 100),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create unique index mail_jobs_dedupe on mail_jobs (mailbox_id, dedupe_key) where state = 'queued' and dedupe_key is not null`.execute(db);
  await sql`create index mail_jobs_due on mail_jobs (run_after) where state = 'queued'`.execute(db);
  await sql`create index mail_jobs_mailbox on mail_jobs (mailbox_id, state)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table mail_jobs`.execute(db);
  await sql`drop table drafts`.execute(db);
  await sql`drop table uploads`.execute(db);
}
