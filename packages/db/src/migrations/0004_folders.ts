import { sql, type Kysely } from "kysely";

// TASK-008 folder discovery: one row per IMAP folder of a mailbox. Never edit after merge.
//
// `mailbox_id` has no foreign key yet: the `mailboxes` table belongs to stream A (TASK-007, ADR-023). The migration
// that creates `mailboxes` adds `foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete
// cascade`. Until then the worker is driven by a mailbox directory interface (apps/worker/src/mailbox).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table folders (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants (id) on delete restrict,
      mailbox_id uuid not null,
      path text not null check (length(path) between 1 and 1000),
      name text not null check (length(name) between 1 and 1000),
      parent_path text check (length(parent_path) between 1 and 1000),
      delimiter text check (length(delimiter) = 1),
      special_use text check (special_use in ('inbox', 'drafts', 'sent', 'trash', 'junk', 'archive', 'all', 'flagged')),
      special_use_source text check (special_use_source in ('server', 'name')),
      subscribed boolean not null default false,
      selectable boolean not null default true,
      uidvalidity bigint check (uidvalidity > 0),
      uidnext bigint check (uidnext > 0),
      highestmodseq bigint check (highestmodseq >= 0),
      last_synced_at timestamptz,
      missing_since timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check ((special_use is null) = (special_use_source is null)),
      check (special_use is null or selectable),
      check (special_use is null or missing_since is null),
      unique (mailbox_id, path),
      unique (tenant_id, id)
    )`.execute(db);
  // At most one folder per role in a mailbox (the sync engine picks the Sent folder, the Trash folder, ...).
  await sql`create unique index folders_one_special_use on folders (mailbox_id, special_use) where special_use is not null`.execute(
    db,
  );
  await sql`create index folders_tenant_mailbox on folders (tenant_id, mailbox_id)`.execute(db);
  await sql`comment on column folders.missing_since is 'Not in the last LIST answer since then; purged when still missing after a grace period'`.execute(
    db,
  );
  await sql`comment on column folders.mailbox_id is 'FK to mailboxes (tenant_id, id) added by the migration that creates mailboxes'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table folders`.execute(db);
}
