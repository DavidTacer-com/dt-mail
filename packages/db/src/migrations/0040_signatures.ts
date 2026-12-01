import { sql, type Kysely } from "kysely";

// TASK-041 (ADR-067): a signature per mailbox (identity). Expand-only: three new columns with defaults. Never edit after
// merge.
// - `signature_html`: cleaned by `sanitizeSignatureHtml` (@dt-mail/mail-html) before it is stored; null = no signature.
//   At most 10 240 UTF-8 bytes (the api refuses more with 400 `too_large`; the check is the last guard).
// - `signature_on_new`, `signature_on_reply`: the composer inserts it in new messages / in replies and forwards
//   (Outlook-like defaults: both on).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table mailboxes
      add column signature_html text check (octet_length(signature_html) between 1 and 10240),
      add column signature_on_new boolean not null default true,
      add column signature_on_reply boolean not null default true`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes drop column signature_html, drop column signature_on_new, drop column signature_on_reply`.execute(db);
}
