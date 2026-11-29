import { sql, type Kysely } from "kysely";

// TASK-011b (ADR-038): snippets are rebuilt from stored bodies when the snippet rules change. `snippet_version` is
// the rules version a row's snippet was built with (0 = before TASK-011b); the worker rebuilds fetched rows below the
// current version in small batches, resumable because progress lives in the rows. A constant default adds the column
// without rewriting the table. The index serves "fetched rows of this mailbox below version N" for any N.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column snippet_version smallint not null default 0`.execute(db);
  await sql`create index messages_snippet_rebuild on messages (mailbox_id, snippet_version) where body_state = 'fetched'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_snippet_rebuild`.execute(db);
  await sql`alter table messages drop column snippet_version`.execute(db);
}
