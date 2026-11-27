import { sql, type Kysely } from "kysely";

// TASK-007-2: native clients (ADR-013). One `sessions` table for every token kind: `cookie` (web), `access` (15 min)
// and `refresh` (rotating, 60 days from the last use). A rotated refresh token is kept, revoked, with `replaced_by`
// set: presenting it again means it was stolen, and the whole device is revoked. Expand-only (default 'cookie' keeps
// the previous release's inserts valid).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table sessions add column kind text not null default 'cookie' check (kind in ('cookie', 'access', 'refresh'))`.execute(db);
  await sql`alter table sessions add column replaced_by uuid references sessions (id) on delete set null`.execute(db);
  await sql`create index sessions_replaced_by on sessions (replaced_by)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Without the column, native rows would look like cookie sessions: remove them first (their clients sign in again).
  await sql`delete from sessions where kind <> 'cookie'`.execute(db);
  await sql`drop index sessions_replaced_by`.execute(db);
  await sql`alter table sessions drop column replaced_by`.execute(db);
  await sql`alter table sessions drop column kind`.execute(db);
}
