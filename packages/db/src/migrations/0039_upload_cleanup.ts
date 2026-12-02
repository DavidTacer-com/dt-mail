import { sql, type Kysely } from "kysely";

// TASK-044 (ADR-066): orphan upload cleanup. The worker asks, per upload, whether any draft still lists it
// (`drafts.attachment_ids @> array[upload]`); a GIN index answers that without scanning every draft (deleted drafts stay
// as rows). Expand-only: one index. Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create index drafts_attachment_ids on drafts using gin (attachment_ids)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index drafts_attachment_ids`.execute(db);
}
