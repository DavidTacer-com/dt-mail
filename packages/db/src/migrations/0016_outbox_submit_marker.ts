import { sql, type Kysely } from "kysely";

// TASK-019-2: set right before the SMTP submission and cleared only on a definite refusal. A retry that finds it set
// without `smtp_accepted_at` cannot know whether the server took the message, so it does not submit again.
// Expand-only. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table outbox add column submit_started_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table outbox drop column submit_started_at`.execute(db);
}
