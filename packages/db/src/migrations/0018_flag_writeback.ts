import { sql, type Kysely } from "kysely";

// TASK-013-1 (ADR-031): a user's flag change is applied locally at once and written to IMAP by the worker. Until then
// `pending_flag_ops` holds the wanted value and the previous one (for the revert when the server refuses), and the
// sync does not overwrite that flag of that location. `undo_snapshots` back the undo of an action (single use,
// 10 minutes). Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table pending_flag_ops (
      folder_id uuid not null,
      uid bigint not null,
      flag text not null check (flag in ('\\Seen', '\\Flagged')),
      tenant_id uuid not null,
      mailbox_id uuid not null,
      message_id uuid not null,
      value boolean not null,
      -- Location state before the first pending change (kept when the flag is changed again before the write-back).
      previous boolean not null,
      seq bigint generated always as identity,
      created_at timestamptz not null default now(),
      primary key (folder_id, uid, flag),
      foreign key (folder_id, uid) references message_locations (folder_id, uid) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index pending_flag_ops_mailbox on pending_flag_ops (mailbox_id, seq)`.execute(db);

  await sql`
    create table undo_snapshots (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      -- [{ folderId, uidvalidity, uid, flag, value }]: the state to restore. Ids and flags only, no mail content.
      entries jsonb not null check (jsonb_typeof(entries) = 'array'),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null default now() + interval '10 minutes',
      used_at timestamptz,
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index undo_snapshots_expires on undo_snapshots (expires_at)`.execute(db);

  // Set when the cache may differ from the server in ways CHANGEDSINCE cannot see (a write-back given up and reverted):
  // the next pass does a full flag diff. Cleared only by a pass that read it before doing that diff, so a request made
  // while a pass runs is not lost (TASK-013-1 review round 1).
  await sql`alter table folders add column full_diff_requested_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table folders drop column full_diff_requested_at`.execute(db);
  await sql`drop table undo_snapshots`.execute(db);
  await sql`drop table pending_flag_ops`.execute(db);
}
