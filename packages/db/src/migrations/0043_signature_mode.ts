import { sql, type Kysely } from "kysely";

// TASK-041b (ADR-070): HTML signatures. Expand-only: one new column with a default, and a wider size check. Never edit
// after merge.
// - `signature_mode`: how the signature was written — `simple` (the composer's editor, ADR-067) or `html` (pasted HTML
//   code, cleaned by `sanitizeHtmlSignature`). Existing signatures are `simple`.
// - The size check grows from 10 240 to 32 768 UTF-8 bytes (an HTML signature's limit; the api keeps 10 240 for a simple
//   one). The code before this migration never writes more than 10 240, so it runs unchanged against the new check.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table mailboxes
      add column signature_mode text not null default 'simple' check (signature_mode in ('simple', 'html')),
      drop constraint mailboxes_signature_html_check,
      add constraint mailboxes_signature_html_check check (octet_length(signature_html) between 1 and 32768)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Signatures over 10 240 bytes cannot meet the old check: they are removed (only HTML signatures can be that large).
  await sql`update mailboxes set signature_html = null where octet_length(signature_html) > 10240`.execute(db);
  await sql`
    alter table mailboxes
      drop column signature_mode,
      drop constraint mailboxes_signature_html_check,
      add constraint mailboxes_signature_html_check check (octet_length(signature_html) between 1 and 10240)`.execute(db);
}
