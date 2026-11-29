import { sql, type Kysely } from "kysely";

// TASK-020 search (ADR-042): a weighted tsvector per message in its own table with a GIN index (mailbox_id, tsv), the text search
// configuration `dt_search` ('simple' plus unaccent, so "pošta" and "posta" are one lexeme), and
// `messages.search_version` (0 = not indexed yet or the body changed; the worker indexes rows below `SEARCH_VERSION` in
// batches, newest first). Both new `messages` columns are metadata-only changes (no table rewrite). Never edit after merge.

/** Every token type the 'simple' configuration maps (`pg_ts_config_map`), now through unaccent first. */
const TOKEN_TYPES = sql.raw(
  "asciihword, asciiword, email, file, float, host, hword, hword_asciipart, hword_numpart, hword_part, int, numhword, numword, sfloat, uint, url, url_path, version, word",
);

export async function up(db: Kysely<unknown>): Promise<void> {
  // Trusted contrib extensions (PostgreSQL 13+): a database owner may create them. btree_gin lets one GIN index hold
  // mailbox_id next to the vector, so a search reads only the user's mailboxes, however many tenants share the table.
  await sql`create extension if not exists unaccent`.execute(db);
  await sql`create extension if not exists btree_gin`.execute(db);
  await sql`create text search configuration dt_search (copy = simple)`.execute(db);
  await sql`alter text search configuration dt_search alter mapping for ${TOKEN_TYPES} with unaccent, simple`.execute(db);

  await sql`
    create table message_search (
      message_id uuid primary key,
      tenant_id uuid not null,
      mailbox_id uuid not null,
      -- Weights: A subject, B from, C to/cc/bcc, D body text (operators subject:, from:, to: match one weight).
      tsv tsvector not null,
      indexed_at timestamptz not null default now(),
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  // No other index on mailbox_id: the planner would filter a mailbox's rows by detoasting every vector (TASK-020 load test).
  await sql`create index message_search_tsv on message_search using gin (mailbox_id, tsv)`.execute(db);

  await sql`alter table messages add column search_version smallint not null default 0 check (search_version >= 0)`.execute(db);
  await sql`create index messages_search_version on messages (mailbox_id, search_version)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index messages_search_version`.execute(db);
  await sql`alter table messages drop column search_version`.execute(db);
  await sql`drop table message_search`.execute(db);
  await sql`drop text search configuration dt_search`.execute(db);
  await sql`drop extension if exists btree_gin`.execute(db);
  await sql`drop extension if exists unaccent`.execute(db);
}
