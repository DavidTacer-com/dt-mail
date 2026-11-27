import { sql, type Kysely } from "kysely";

// TASK-004b-2: ordered change records per user behind GET /api/v1/sync (ADR-013). Expand-only.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table changes (
      seq bigint generated always as identity primary key,
      tenant_id uuid not null,
      user_id uuid not null,
      entity text not null check (entity in ('thread', 'message', 'label', 'mailbox')),
      entity_id uuid not null,
      op text not null check (op in ('upsert', 'delete')),
      at timestamptz not null default now(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index changes_user_seq on changes (user_id, seq)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table changes`.execute(db);
}
