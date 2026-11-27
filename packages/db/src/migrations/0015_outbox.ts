import { sql, type Kysely } from "kysely";

// TASK-019: the outbox. A send request freezes the draft and schedules an `outbox.send` mail job at `send_at` (the
// undo window); the worker submits over SMTP, files the Sent copy and marks the replied message. Expand-only. Never
// edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table outbox (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      draft_id uuid not null,
      -- scheduled: waiting for send_at (cancellable); sending: claimed by the worker; sent; failed; cancelled.
      state text not null default 'scheduled' check (state in ('scheduled', 'sending', 'sent', 'failed', 'cancelled')),
      send_at timestamptz not null,
      -- Set by the worker before the SMTP submission; a retry after an accepted submission never submits again.
      message_id text check (length(message_id) <= 998),
      smtp_accepted_at timestamptz,
      sent_at timestamptz,
      last_error_code text check (length(last_error_code) <= 100),
      -- to + cc + bcc at request time, for the per-user recipient limit.
      recipients integer not null check (recipients between 1 and 100),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (tenant_id, id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      -- No cascade: the send history (and the rate limit counting it) outlives its draft; drafts are soft-deleted.
      foreign key (tenant_id, draft_id) references drafts (tenant_id, id)
    )`.execute(db);
  // One send in flight per draft; the draft is frozen meanwhile.
  await sql`create unique index outbox_draft_active on outbox (draft_id) where state in ('scheduled', 'sending')`.execute(db);
  // Per-user send rate limit counts recent requests.
  await sql`create index outbox_user_created on outbox (user_id, created_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table outbox`.execute(db);
}
