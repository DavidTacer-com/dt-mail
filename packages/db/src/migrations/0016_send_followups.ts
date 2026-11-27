import { sql, type Kysely } from "kysely";

// TASK-019-2 follow-ups. Expand-only. Never edit after merge.
// - outbox.submit_started_at: set right before the SMTP submission and cleared only on a definite refusal. A retry
//   that finds it set without `smtp_accepted_at` cannot know whether the server took the message, so it does not
//   submit again.
// - Indexes on the drafts' message references (stream B2's request): deleting a message checks these foreign keys
//   (`on delete set null`), which scanned `drafts` without them.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table outbox add column submit_started_at timestamptz`.execute(db);
  await sql`create index drafts_reply_to on drafts (reply_to_message_id) where reply_to_message_id is not null`.execute(db);
  await sql`create index drafts_forward_of on drafts (forward_of_message_id) where forward_of_message_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index drafts_forward_of`.execute(db);
  await sql`drop index drafts_reply_to`.execute(db);
  await sql`alter table outbox drop column submit_started_at`.execute(db);
}
