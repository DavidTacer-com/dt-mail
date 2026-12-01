import { sql, type Kysely } from "kysely";

// TASK-018f (ADR-063): drafts never bump a thread or replace its snippet. Expand-only: two columns with defaults. Never
// edit after merge.
// - `threads.last_message_at` and `snippet` now come from the thread's newest non-draft message (a thread with only
//   drafts keeps the draft's); `last_draft_at` is the newest draft's time (null: none), the Drafts view's sort time.
// - `aggregate_version`: rules version the list columns were computed with (`THREAD_AGGREGATE_VERSION`); rows with a
//   lower one are recomputed by the worker in batches (resumable, like `messages.snippet_version`).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table threads add column last_draft_at timestamptz`.execute(db);
  await sql`alter table threads add column aggregate_version smallint not null default 0`.execute(db);
  await sql`create index threads_aggregate_rebuild on threads (mailbox_id, aggregate_version)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index threads_aggregate_rebuild`.execute(db);
  await sql`alter table threads drop column aggregate_version`.execute(db);
  await sql`alter table threads drop column last_draft_at`.execute(db);
}
