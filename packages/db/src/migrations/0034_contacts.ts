import { sql, type Kysely } from "kysely";

// TASK-039 recipient suggestions (ADR-055): `contacts`, one row per (mailbox, address) derived from the user's own mail:
// sent counts from the To/Cc/Bcc of messages in a Sent folder (and of sends the worker just completed), received
// counts from the From of everything else. The worker fills it in the sync cycle from `messages.contacts_version`
// (0 = not counted yet; the same step is the resumable backfill). `name_key` is the accent-folded, lower-cased name
// the api matches word starts against. Expand-only: a new table and a metadata-only column. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table contacts (
      tenant_id uuid not null,
      user_id uuid not null,
      mailbox_id uuid not null,
      -- Lower-case address; personal data, never logged.
      address text not null check (length(address) between 3 and 254),
      -- Newest non-empty name seen with the address, and its folded matching key (core contactKey).
      name text not null default '' check (length(name) <= 200),
      name_key text not null default '' check (length(name_key) <= 200),
      name_at timestamptz,
      sent_count integer not null default 0 check (sent_count >= 0),
      received_count integer not null default 0 check (received_count >= 0),
      last_sent_at timestamptz,
      last_seen_at timestamptz,
      primary key (mailbox_id, address),
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade
    )`.execute(db);
  // The suggest query reads one user's rows (a few thousand at most) and filters them; no per-pattern index.
  await sql`create index contacts_user on contacts (tenant_id, user_id)`.execute(db);

  await sql`alter table messages add column contacts_version smallint not null default 0 check (contacts_version >= 0)`.execute(db);
  await sql`create index messages_contacts_version on messages (mailbox_id, contacts_version)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_contacts_version`.execute(db);
  await sql`alter table messages drop column contacts_version`.execute(db);
  await sql`drop table contacts`.execute(db);
}
