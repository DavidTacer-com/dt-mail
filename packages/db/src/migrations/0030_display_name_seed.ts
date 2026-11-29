import { sql, type Kysely } from "kysely";

// TASK-037 (ADR-050): the worker fills an empty sender name once, from the From name of the newest own message in Sent.
// `display_name_seeded_at`: that seed ran, or the user set or cleared the name (then it never runs). Rows that already
// have a name count as seeded; rows without one (the mailboxes from before this task) get the seed once. Expand-only.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes add column display_name_seeded_at timestamptz`.execute(db);
  await sql`update mailboxes set display_name_seeded_at = now() where display_name is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes drop column display_name_seeded_at`.execute(db);
}
