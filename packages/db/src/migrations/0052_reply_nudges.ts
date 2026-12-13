import { sql, type Kysely } from "kysely";

// TASK-064 (ADR-082): reply reminders ("nudges"). Expand-only. Never edit after merge.
// - `users.nudge_days`: after how many days without an answer a conversation the user wrote last comes back to the top of
//   the Inbox (0 = off; 2, 3, 5 or 7; default 3, like Gmail's suggestion).
// - `reply_nudges`: one row per own sent message the worker looked at, so each message is judged once. `active` = shown
//   ("Poslano pred 3 dnevi. Ga želite opomniti?"), `skipped` = not eligible (`reason`: self, no_reply, bulk, automatic),
//   `dismissed` = the user closed it (or archived, deleted, marked as spam or moved the conversation), `cleared` = a newer
//   message came, the conversation went to Trash or Spam, the setting was turned off, or it aged out. Ids, times and
//   a reason code only: no address, subject or text. Goes with the message (cascade), so with the mailbox and the user.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users add column nudge_days smallint not null default 3`.execute(db);
  await sql`alter table users add constraint users_nudge_days_check check (nudge_days in (0, 2, 3, 5, 7))`.execute(db);
  await sql`
    create table reply_nudges (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      message_id uuid not null unique,
      state text not null check (state in ('active', 'skipped', 'dismissed', 'cleared')),
      reason text check (reason is null or reason in ('self', 'no_reply', 'bulk', 'automatic')),
      sent_at timestamptz not null,
      due_at timestamptz not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check ((state = 'skipped') = (reason is not null)),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  // The list (`GET /nudges`) and the worker's clearing pass read only the active rows.
  await sql`create index reply_nudges_active on reply_nudges (user_id, due_at desc) where state = 'active'`.execute(db);
  await sql`create index reply_nudges_mailbox on reply_nudges (mailbox_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table reply_nudges`.execute(db);
  await sql`alter table users drop constraint users_nudge_days_check`.execute(db);
  await sql`alter table users drop column nudge_days`.execute(db);
}
