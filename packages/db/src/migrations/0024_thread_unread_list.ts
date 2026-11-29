import { sql, type Kysely } from "kysely";

// TASK-034 (ADR-041): the Unread view lists a mailbox's unread threads (`GET /threads?unread=true`) in the list's keyset
// order. Through `threads_mailbox_list` a mailbox with a few unread threads among thousands of read ones would walk
// every read row; this partial index holds only the unread ones, in the same order. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create index threads_mailbox_unread on threads (mailbox_id, last_message_at desc, id desc) where unread_count > 0`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index threads_mailbox_unread`.execute(db);
}
