import { sql, type Kysely } from "kysely";

// TASK-016e (ADR-040): stored HTML bodies are re-fetched and re-sanitised when the sanitiser's rules change (TASK-016d
// kept fonts, borders and hidden preheaders that older rules dropped). `body_version` is the sanitiser rules version a
// row's stored body was made with (0 = before TASK-016d); the worker brings fetched rows below the current version up
// to date in small, throttled, resumable batches. A constant default adds the column without rewriting the table. The
// index serves "fetched rows of this mailbox below version N" for any N. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column body_version smallint not null default 0`.execute(db);
  await sql`create index messages_body_resanitize on messages (mailbox_id, body_version) where body_state = 'fetched'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_body_resanitize`.execute(db);
  await sql`alter table messages drop column body_version`.execute(db);
}
