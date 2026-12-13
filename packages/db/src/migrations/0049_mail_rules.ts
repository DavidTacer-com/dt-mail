import { sql, type Kysely } from "kysely";

// TASK-060 rules (filters) and blocked senders (ADR-079). Expand-only: three new tables. Never edit after merge.
// - `mail_rules`: a user's rules, for one mailbox or (mailbox_id null) every mailbox of the user. Conditions are all-of
//   (at least one); actions are flags (read, star) and at most one move. `folder_id` is the target of `move_to =
//   'folder'`; a folder that goes away leaves the rule without a target (set null), and the move is skipped.
// - `blocked_senders`: a user's blocked From addresses or domains (lower case). Mail from them goes to Spam on arrival.
// - `mail_rule_queue`: what the rules and the block list decided for a message when it arrived in the Inbox (or when a
//   new rule was applied to existing Inbox mail). The worker applies it through the local move / flag write-back and
//   deletes the row: one row per message, so a decision is applied at most once.
// No mail content: the conditions are the user's own words; the queue holds ids and the decided actions.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mail_rules (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid,
      position integer not null check (position >= 0),
      enabled boolean not null default true,
      from_contains text check (length(from_contains) between 1 and 200),
      to_contains text check (length(to_contains) between 1 and 200),
      subject_contains text check (length(subject_contains) between 1 and 200),
      has_attachment boolean not null default false,
      mark_read boolean not null default false,
      star boolean not null default false,
      move_to text check (move_to in ('archive', 'junk', 'trash', 'folder')),
      folder_id uuid references folders (id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      check (from_contains is not null or to_contains is not null or subject_contains is not null or has_attachment),
      check (mark_read or star or move_to is not null),
      check (move_to is distinct from 'folder' or mailbox_id is not null),
      check (folder_id is null or move_to = 'folder')
    )`.execute(db);
  await sql`create index mail_rules_user on mail_rules (tenant_id, user_id, position)`.execute(db);
  await sql`create index mail_rules_folder on mail_rules (folder_id) where folder_id is not null`.execute(db);

  await sql`
    create table blocked_senders (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      kind text not null check (kind in ('address', 'domain')),
      value text not null check (length(value) between 1 and 254 and value = lower(value)),
      created_at timestamptz not null default now(),
      unique (user_id, kind, value),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);

  await sql`
    create table mail_rule_queue (
      message_id uuid primary key references messages (id) on delete cascade,
      tenant_id uuid not null,
      mailbox_id uuid not null,
      reason text not null check (reason in ('rule', 'blocked')),
      mark_read boolean not null default false,
      star boolean not null default false,
      move_to text check (move_to in ('archive', 'junk', 'trash', 'folder')),
      folder_id uuid references folders (id) on delete set null,
      created_at timestamptz not null default now(),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index mail_rule_queue_mailbox on mail_rule_queue (mailbox_id, created_at)`.execute(db);
  await sql`create index mail_rule_queue_folder on mail_rule_queue (folder_id) where folder_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table mail_rule_queue`.execute(db);
  await sql`drop table blocked_senders`.execute(db);
  await sql`drop table mail_rules`.execute(db);
}
