import { sql, type Kysely } from "kysely";

// TASK-067 (ADR-084): folder management. The api creates, renames and deletes a mailbox's folders on the IMAP server
// and then its own `folders` rows. Expand-only. Never edit after merge.
// - `mailboxes.folders_changed_at`: when the api last changed the mailbox's folders. Folder discovery (worker) drops a
//   LIST answer it read before that time: the answer predates the change and would undo it locally (a renamed folder
//   listed under its old name, a deleted one again).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes add column folders_changed_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes drop column folders_changed_at`.execute(db);
}
