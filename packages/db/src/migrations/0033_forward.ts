import { sql, type Kysely } from "kysely";

// TASK-018d (ADR-054): forwarding a message. The forwarded original is stored with the draft (`forwarded_html`,
// `forwarded_text`, built once by the api, not editable), and the original's attachments become uploads of the
// draft that the worker fills from IMAP (`state` pending → ready | failed). Expand-only: existing uploads are
// `ready` with content. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table drafts add column forwarded_html text not null default '' check (length(forwarded_html) <= 2000000)`.execute(db);
  await sql`alter table drafts add column forwarded_text text not null default '' check (length(forwarded_text) <= 1000000)`.execute(db);

  await sql`alter table uploads add column state text not null default 'ready' check (state in ('pending', 'ready', 'failed'))`.execute(db);
  await sql`alter table uploads add column error_code text check (length(error_code) <= 50)`.execute(db);
  // The part a pending copy is fetched from; set null when the original goes (the copy then fails).
  await sql`alter table uploads add column source_attachment_id uuid references attachments (id) on delete set null`.execute(db);
  // Content-ID of an inline image the forwarded HTML refers to as `cid:` (sent as an inline part).
  await sql`alter table uploads add column content_id text check (length(content_id) <= 998)`.execute(db);
  await sql`alter table uploads alter column content drop not null`.execute(db);
  await sql`alter table uploads add constraint uploads_content_state check ((state = 'ready') = (content is not null))`.execute(db);
  // A pending copy carries the original's size on the server until its bytes are in; a ready one stays ≤ 25 MB.
  await sql`alter table uploads drop constraint uploads_size_check`.execute(db);
  await sql`alter table uploads add constraint uploads_size_check check (size >= 0 and (state <> 'ready' or size <= 26214400))`.execute(db);
  // Deleting attachments (mailbox purge) looks up their copies.
  await sql`create index uploads_source on uploads (source_attachment_id) where source_attachment_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from uploads where state <> 'ready'`.execute(db);
  await sql`drop index uploads_source`.execute(db);
  await sql`alter table uploads drop constraint uploads_size_check`.execute(db);
  await sql`alter table uploads add constraint uploads_size_check check (size between 0 and 26214400)`.execute(db);
  await sql`alter table uploads drop constraint uploads_content_state`.execute(db);
  await sql`alter table uploads alter column content set not null`.execute(db);
  await sql`alter table uploads drop column content_id`.execute(db);
  await sql`alter table uploads drop column source_attachment_id`.execute(db);
  await sql`alter table uploads drop column error_code`.execute(db);
  await sql`alter table uploads drop column state`.execute(db);
  await sql`alter table drafts drop column forwarded_text`.execute(db);
  await sql`alter table drafts drop column forwarded_html`.execute(db);
}
