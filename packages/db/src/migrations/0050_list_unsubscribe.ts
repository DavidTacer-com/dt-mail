import { sql, type Kysely } from "kysely";

// TASK-061 (ADR-080): one-click unsubscribe. Expand-only. Never edit after merge.
// - `unsubscribe_url`: the first https URI of the message's List-Unsubscribe header (RFC 2369), at most 2048 characters.
// - `unsubscribe_mailto`: the first mailto: URI of that header, at most 2048 characters.
// - `unsubscribe_one_click`: List-Unsubscribe-Post is `List-Unsubscribe=One-Click` (RFC 8058) and an https URI exists.
// - `unsubscribe_checked`: the sync has read the two headers (false: a row stored before this migration; a bounded worker
//   step reads them for recent mail and settles the rest).
// - `unsubscribed_at` / `unsubscribed_via`: the user unsubscribed from this message, and how.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table messages add column unsubscribe_url text check (char_length(unsubscribe_url) <= 2048)`.execute(db);
  await sql`alter table messages add column unsubscribe_mailto text check (char_length(unsubscribe_mailto) <= 2048)`.execute(db);
  await sql`alter table messages add column unsubscribe_one_click boolean not null default false`.execute(db);
  await sql`alter table messages add column unsubscribe_checked boolean not null default false`.execute(db);
  await sql`alter table messages add column unsubscribed_at timestamptz`.execute(db);
  await sql`alter table messages add column unsubscribed_via text check (unsubscribed_via in ('one_click', 'mailto', 'link'))`.execute(db);
  await sql`alter table messages add constraint messages_unsubscribed_pair check ((unsubscribed_at is null) = (unsubscribed_via is null))`.execute(db);
  // The worker's backfill: per mailbox, newest unchecked rows first.
  await sql`create index messages_unsubscribe_unchecked on messages (mailbox_id, received_at desc) where not unsubscribe_checked`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_unsubscribe_unchecked`.execute(db);
  await sql`alter table messages drop constraint messages_unsubscribed_pair`.execute(db);
  for (const c of ["unsubscribed_via", "unsubscribed_at", "unsubscribe_checked", "unsubscribe_one_click", "unsubscribe_mailto", "unsubscribe_url"]) {
    await sql`alter table messages drop column ${sql.ref(c)}`.execute(db);
  }
}
