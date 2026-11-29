import { sql, type Kysely } from "kysely";

// Missing role folders (ADR-044): Delete, Archive and Spam in a mailbox that has no Trash, Archive or Junk folder on the
// server create the folder row at once (`server_create = 'pending'`) and move the messages into it locally; the worker
// creates the folder on the server before the MOVE. A CREATE the server refused leaves the row `refused` (the moves go
// back), so the next action answers a specific error instead of trying again at once. Expand-only. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table folders
      add column server_create text check (server_create in ('pending', 'refused')),
      add column server_create_at timestamptz,
      add constraint folders_server_create_at check ((server_create is null) = (server_create_at is null))`.execute(db);
  await sql`comment on column folders.server_create is 'pending: created by the app, not yet on the server; refused: the server refused the CREATE (ADR-044)'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table folders drop constraint folders_server_create_at, drop column server_create_at, drop column server_create`.execute(db);
}
