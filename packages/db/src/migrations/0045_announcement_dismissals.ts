import { sql, type Kysely } from "kysely";

// TASK-052 (ADR-073). Expand-only. Never edit after merge.
// - `announcement_dismissals`: one row per user and announcement the user closed ("Hvala", X, Esc). The announcements
//   themselves live in the web code (id, dates, texts); the id is a short slug the api only stores. Goes with the user
//   (cascade). No content, no address: user id, slug and time.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table announcement_dismissals (
      tenant_id uuid not null,
      user_id uuid not null,
      announcement_id text not null check (announcement_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
      dismissed_at timestamptz not null default now(),
      primary key (user_id, announcement_id),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table announcement_dismissals`.execute(db);
}
