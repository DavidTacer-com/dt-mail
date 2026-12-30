import { sql, type Kysely } from "kysely";

// TASK-083 (ADR-091): automatic replies ("out of office"). Expand-only. Never edit after merge.
// - `auto_reply_settings`: one row per user: on/off, the optional window, the shared subject and text, and
//   `period_started_at` (set when the reply is switched on or its text changes: every sender may get one again).
// - `auto_reply_mailboxes`: which of the user's mailboxes answer, each optionally with its own subject and text (null =
//   the shared one). Goes with the mailbox.
// - `auto_reply_queue`: a new Inbox message the worker will answer (decided when its row is created); `started_at` set
//   right before the SMTP submission, so a crash never answers twice. Goes with the message.
// - `auto_reply_sent`: when a sender last got a reply from a mailbox (one per sender and period); lower-case address,
//   needed to keep to one reply per sender. Goes with the mailbox.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table auto_reply_settings (
      tenant_id uuid not null,
      user_id uuid not null,
      enabled boolean not null default false,
      starts_at timestamptz,
      ends_at timestamptz,
      subject text not null default '',
      body text not null default '',
      period_started_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (tenant_id, user_id),
      check (starts_at is null or ends_at is null or starts_at < ends_at),
      check (char_length(subject) <= 200 and char_length(body) <= 10000),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`
    create table auto_reply_mailboxes (
      mailbox_id uuid primary key,
      tenant_id uuid not null,
      user_id uuid not null,
      subject text,
      body text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check ((subject is null) = (body is null)),
      check (subject is null or (char_length(subject) <= 200 and char_length(body) <= 10000)),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index auto_reply_mailboxes_user on auto_reply_mailboxes (tenant_id, user_id)`.execute(db);
  await sql`
    create table auto_reply_queue (
      message_id uuid primary key,
      tenant_id uuid not null,
      mailbox_id uuid not null,
      started_at timestamptz,
      created_at timestamptz not null default now(),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index auto_reply_queue_mailbox on auto_reply_queue (mailbox_id, created_at)`.execute(db);
  await sql`
    create table auto_reply_sent (
      mailbox_id uuid not null,
      address text not null,
      tenant_id uuid not null,
      sent_at timestamptz not null default now(),
      primary key (mailbox_id, address),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  // The daily cap counts a mailbox's replies of the last 24 hours.
  await sql`create index auto_reply_sent_recent on auto_reply_sent (mailbox_id, sent_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table auto_reply_sent`.execute(db);
  await sql`drop table auto_reply_queue`.execute(db);
  await sql`drop table auto_reply_mailboxes`.execute(db);
  await sql`drop table auto_reply_settings`.execute(db);
}
