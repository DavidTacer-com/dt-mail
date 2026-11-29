import { sql, type Kysely } from "kysely";

// TASK-023-1 (ADR-043): "delete forever" in Trash. The locations go locally at once; each one the server still has is a
// `pending_expunges` row (folder, UID and the folder's UIDVALIDITY when the user acted) until the worker's
// `writeback.expunge` job has set \Deleted and expunged it. A row whose folder was reset (other UIDVALIDITY) is dropped
// unwritten: the UID names another message then. New table only. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table pending_expunges (
      folder_id uuid not null,
      uid bigint not null check (uid between 1 and 4294967295),
      uidvalidity bigint not null,
      tenant_id uuid not null,
      mailbox_id uuid not null,
      seq bigint generated always as identity,
      created_at timestamptz not null default now(),
      primary key (folder_id, uid),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, folder_id) references folders (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index pending_expunges_mailbox on pending_expunges (mailbox_id, seq)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table pending_expunges`.execute(db);
}
