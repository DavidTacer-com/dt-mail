import { sql, type Kysely } from "kysely";

// TASK-013-2 (ADR-033): a user's move is local at once. The location keeps its row but moves to the target folder under
// a placeholder UID (>= 2^32, outside the IMAP range, from `local_uid_seq`) until the worker has moved the message on
// the server and knows its new UID. `pending_moves` remembers where it came from (for the IMAP command, the revert and
// a chain of moves made before the write-back ran). Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  // Placeholder UIDs: every sync query bounds UIDs by the server's UIDNEXT (< 2^32), so it never sees them.
  await sql`alter table message_locations drop constraint message_locations_uid_check`.execute(db);
  await sql`alter table message_locations add constraint message_locations_uid_check check (uid >= 1)`.execute(db);
  await sql`create sequence local_uid_seq as bigint minvalue 4294967296 start 4294967296`.execute(db);

  // A pending flag change follows its location when the move renames it (placeholder, then the real UID).
  await sql`alter table pending_flag_ops drop constraint pending_flag_ops_folder_id_uid_fkey`.execute(db);
  await sql`alter table pending_flag_ops add constraint pending_flag_ops_folder_id_uid_fkey
    foreign key (folder_id, uid) references message_locations (folder_id, uid) on delete cascade on update cascade`.execute(db);

  await sql`
    create table pending_moves (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      mailbox_id uuid not null,
      message_id uuid not null,
      -- Where the message is on the server (and goes back to on a revert).
      from_folder_id uuid not null,
      from_uidvalidity bigint not null,
      from_uid bigint not null check (from_uid between 1 and 4294967295),
      -- Where the user wants it; the location is (to_folder_id, local_uid) until the write-back.
      to_folder_id uuid not null,
      local_uid bigint not null unique check (local_uid >= 4294967296),
      -- COPY fallback (no MOVE): the copy exists on the server under this UID, only the source removal is left.
      copied_uid bigint check (copied_uid between 1 and 4294967295),
      seq bigint generated always as identity,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (from_folder_id, from_uid),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade,
      foreign key (tenant_id, from_folder_id) references folders (tenant_id, id) on delete cascade,
      foreign key (tenant_id, to_folder_id) references folders (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index pending_moves_mailbox on pending_moves (mailbox_id, seq)`.execute(db);
  await sql`create index pending_moves_to on pending_moves (to_folder_id, local_uid)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table pending_moves`.execute(db);
  await sql`alter table pending_flag_ops drop constraint pending_flag_ops_folder_id_uid_fkey`.execute(db);
  await sql`alter table pending_flag_ops add constraint pending_flag_ops_folder_id_uid_fkey
    foreign key (folder_id, uid) references message_locations (folder_id, uid) on delete cascade`.execute(db);
  await sql`delete from message_locations where uid > 4294967295`.execute(db);
  await sql`drop sequence local_uid_seq`.execute(db);
  await sql`alter table message_locations drop constraint message_locations_uid_check`.execute(db);
  await sql`alter table message_locations add constraint message_locations_uid_check check (uid between 1 and 4294967295)`.execute(db);
}
