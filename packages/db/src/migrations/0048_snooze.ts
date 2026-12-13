import { sql, type Kysely } from "kysely";

// TASK-059 (ADR-078): snooze ("remind me later"). Local state only: the messages stay in INBOX on the IMAP server and
// other clients see nothing; DT Mail hides a snoozed conversation from its Inbox until the wake time. Expand-only.
// Never edit after merge.
// - `threads.snoozed_until`: the wake time (null = not snoozed); `snoozed_at`: when the user snoozed it (mail that
//   arrives after it wakes the conversation at once); `woke_at`: the last wake, the Inbox's sort time until newer mail.
// - `threads_snoozed`: the Snoozed view (per mailbox, soonest first) and the worker's due scan; few rows.
// - `threads_mailbox_inbox_list`: the Inbox's keyset order `greatest(last_message_at, woke_at)`, so a woken conversation is
//   on top of the Inbox without sorting every thread of the mailbox.
// - `push_events` kind `snooze` with `thread_id`: the reminder notification at the wake time.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table threads add column snoozed_until timestamptz`.execute(db);
  await sql`alter table threads add column snoozed_at timestamptz`.execute(db);
  await sql`alter table threads add column woke_at timestamptz`.execute(db);
  await sql`alter table threads add constraint threads_snooze_pair check ((snoozed_until is null) = (snoozed_at is null))`.execute(db);
  await sql`create index threads_snoozed on threads (mailbox_id, snoozed_until, id) where snoozed_until is not null`.execute(db);
  await sql`create index threads_snooze_due on threads (snoozed_until) where snoozed_until is not null`.execute(db);
  await sql`create index threads_mailbox_inbox_list on threads (mailbox_id, (greatest(last_message_at, woke_at)) desc, id desc)`.execute(db);

  await sql`alter table push_events add column thread_id uuid`.execute(db);
  await sql`alter table push_events add constraint push_events_thread_fk foreign key (tenant_id, thread_id) references threads (tenant_id, id) on delete cascade`.execute(db);
  await sql`alter table push_events drop constraint push_events_kind_check`.execute(db);
  await sql`alter table push_events add constraint push_events_kind_check check (kind in ('mail', 'test', 'app_send', 'snooze'))`.execute(db);
  await sql`alter table push_events add constraint push_events_snooze_thread check ((kind = 'snooze') = (thread_id is not null and mailbox_id is not null))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from push_events where kind = 'snooze'`.execute(db);
  await sql`alter table push_events drop constraint push_events_snooze_thread`.execute(db);
  await sql`alter table push_events drop constraint push_events_kind_check`.execute(db);
  await sql`alter table push_events add constraint push_events_kind_check check (kind in ('mail', 'test', 'app_send'))`.execute(db);
  await sql`alter table push_events drop column thread_id`.execute(db);
  await sql`drop index threads_mailbox_inbox_list`.execute(db);
  await sql`drop index threads_snooze_due`.execute(db);
  await sql`drop index threads_snoozed`.execute(db);
  await sql`alter table threads drop constraint threads_snooze_pair`.execute(db);
  await sql`alter table threads drop column woke_at`.execute(db);
  await sql`alter table threads drop column snoozed_at`.execute(db);
  await sql`alter table threads drop column snoozed_until`.execute(db);
}
