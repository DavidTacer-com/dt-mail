import { sql, type Kysely } from "kysely";

// TASK-038 (ADR-053): draft upserts and deletes become change records, so a draft saved on one device reaches the other
// devices live. The entity check gains 'draft'; no data changes. Expand-only (older writers never write it). Never edit
// after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table changes drop constraint changes_entity_check`.execute(db);
  await sql`alter table changes add constraint changes_entity_check check (entity in ('thread', 'message', 'label', 'mailbox', 'draft'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from changes where entity = 'draft'`.execute(db);
  await sql`alter table changes drop constraint changes_entity_check`.execute(db);
  await sql`alter table changes add constraint changes_entity_check check (entity in ('thread', 'message', 'label', 'mailbox'))`.execute(db);
}
