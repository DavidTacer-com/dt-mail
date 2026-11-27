import { sql, type Kysely } from "kysely";

// TASK-031 thread and message endpoints: the list index matches the keyset order (last_message_at desc, id desc), and
// `body_requested_at` records a lazy body fetch asked for by the API (picked up by the worker before eager work).
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create index threads_mailbox_list on threads (mailbox_id, last_message_at desc, id desc)`.execute(db);
  await sql`drop index threads_mailbox_last`.execute(db);
  await sql`alter table messages add column body_requested_at timestamptz`.execute(db);
  await sql`create index messages_body_requested on messages (mailbox_id, body_requested_at)
    where body_state = 'pending' and body_requested_at is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_body_requested`.execute(db);
  await sql`alter table messages drop column body_requested_at`.execute(db);
  await sql`create index threads_mailbox_last on threads (mailbox_id, last_message_at desc)`.execute(db);
  await sql`drop index threads_mailbox_list`.execute(db);
}
