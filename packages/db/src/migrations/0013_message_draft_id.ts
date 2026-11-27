import { sql, type Kysely } from "kysely";

// TASK-031-3: `messages.draft_id` links the IMAP copy of a draft (header `X-DT-Draft-Id`) to its `drafts` row. The
// `drafts` table and the foreign key (tenant_id, draft_id) → drafts on delete set null come with stream A's TASK-018;
// until then the column stays null. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column draft_id uuid`.execute(db);
  await sql`create index messages_draft on messages (draft_id) where draft_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_draft`.execute(db);
  await sql`alter table messages drop column draft_id`.execute(db);
}
