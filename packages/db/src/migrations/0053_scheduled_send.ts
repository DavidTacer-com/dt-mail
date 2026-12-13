import { sql, type Kysely } from "kysely";

// TASK-065 (ADR-083): scheduled send. A send at a time the user chose is an ordinary outbox row with a later `send_at`;
// `scheduled` tells it from the undo window. Expand-only. Never edit after merge.
// - `outbox.scheduled`: the user picked the time (composer "Načrtuj pošiljanje"). Such a row is listed in Načrtovano,
//   its draft leaves Osnutki and the conversation until it is sent, cancelled or failed, and its time can be changed.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table outbox add column scheduled boolean not null default false`.execute(db);
  // Načrtovano: a user's scheduled sends, waiting or failed, by time.
  await sql`create index outbox_user_scheduled on outbox (user_id, send_at) where scheduled and state in ('scheduled', 'sending', 'failed')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index outbox_user_scheduled`.execute(db);
  await sql`alter table outbox drop column scheduled`.execute(db);
}
