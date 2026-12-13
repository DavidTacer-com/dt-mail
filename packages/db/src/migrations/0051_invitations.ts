import { sql, type Kysely } from "kysely";

// TASK-063 (ADR-081): answers to meeting invitations. Expand-only. Never edit after merge.
// - `drafts.calendar_reply`: the iMIP REPLY (an iCalendar object, METHOD:REPLY) the send job attaches as
//   `text/calendar; method=REPLY`. Set only on the hidden drafts the api makes for an answer; such a draft is never
//   saved to the Drafts folder and is soft-deleted when its send is undone, like any sent draft when it is sent.
// - `invitation_responses`: the answers a user sent, one row per answer (latest wins), linked to the send that carries
//   it. An answer whose send was undone or failed does not count. Holds the event's UID and RECURRENCE-ID (derived mail
//   content, like AI summaries): goes with the user, the mailbox and the send (cascade).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table drafts add column calendar_reply text check (length(calendar_reply) <= 65536)`.execute(db);
  await sql`
    create table invitation_responses (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      event_uid text not null check (length(event_uid) between 1 and 1000),
      -- The occurrence (RECURRENCE-ID as an ISO instant or date); '' for the event or series as a whole.
      recurrence_id text not null default '' check (length(recurrence_id) <= 40),
      partstat text not null check (partstat in ('ACCEPTED', 'TENTATIVE', 'DECLINED')),
      sequence integer not null check (sequence >= 0),
      outbox_id uuid not null,
      created_at timestamptz not null default now(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, outbox_id) references outbox (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index invitation_responses_event on invitation_responses (user_id, mailbox_id, event_uid, recurrence_id, created_at desc)`.execute(db);
  await sql`create index invitation_responses_outbox on invitation_responses (outbox_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table invitation_responses`.execute(db);
  await sql`alter table drafts drop column calendar_reply`.execute(db);
}
