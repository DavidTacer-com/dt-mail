import { sql, type Kysely } from "kysely";

// TASK-012-2: one worker owns a mailbox at a time (architecture §4.1) — sync loop, IDLE connection and the mail jobs
// of that mailbox. A lease row with an expiry renewed by heartbeat; another worker takes over once it expired.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mailbox_leases (
      mailbox_id uuid primary key,
      tenant_id uuid not null,
      -- Random id of the worker process; never a host name or anything personal.
      owner text not null check (length(owner) between 1 and 100),
      acquired_at timestamptz not null default now(),
      expires_at timestamptz not null,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index mailbox_leases_owner on mailbox_leases (owner)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table mailbox_leases`.execute(db);
}
