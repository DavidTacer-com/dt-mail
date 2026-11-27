import { sql, type Kysely } from "kysely";

// TASK-031-3: `messages.draft_id` links the IMAP copy of a draft (header `X-DT-Draft-Id`) to its `drafts` row
// (TASK-018-1, migration 0013). Deleting a draft only clears the link: `set null (draft_id)`, never `tenant_id`
// (a plain `set null` on the composite key would null `tenant_id` too and fail). Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column draft_id uuid`.execute(db);
  await sql`
    alter table messages add constraint messages_draft_fk
      foreign key (tenant_id, draft_id) references drafts (tenant_id, id) on delete set null (draft_id)`.execute(db);
  await sql`create index messages_draft on messages (draft_id) where draft_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_draft`.execute(db);
  await sql`alter table messages drop constraint messages_draft_fk`.execute(db);
  await sql`alter table messages drop column draft_id`.execute(db);
}
