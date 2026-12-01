import { sql, type Kysely } from "kysely";

// TASK-028b (ADR-065). Expand-only: one new table. Never edit after merge.
// `ai_summaries`: the latest AI summary of a thread per user, so it survives navigation, reload and other devices. Derived
// mail content like the mail cache (`message_bodies`, `snippet`), not a log: one row per (user, thread), replaced by the next
// summary; the prompt is never stored, nor anything else of the call (`ai_usage` keeps ids and tokens only).
// - `based_on_message_id`: the newest message the summary covered (no FK: the message may go; then the summary is stale).
// - Deleted with the thread (FK cascade; the mailbox purge deletes them first), the mailbox, the user, and when the user
//   turns AI off (`PUT /ai/settings`).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ai_summaries (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      thread_id uuid not null references threads (id) on delete cascade,
      based_on_message_id uuid not null,
      language text not null check (language in ('sl', 'en')),
      text text not null check (length(text) between 1 and 20000),
      omitted_blocks integer not null default 0 check (omitted_blocks >= 0),
      model text not null check (length(model) <= 100),
      created_at timestamptz not null default now(),
      unique (tenant_id, user_id, thread_id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index ai_summaries_thread on ai_summaries (thread_id)`.execute(db);
  await sql`create index ai_summaries_mailbox on ai_summaries (mailbox_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table ai_summaries`.execute(db);
}
