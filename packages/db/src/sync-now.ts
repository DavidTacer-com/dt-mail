import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

/**
 * Postgres NOTIFY channel "check these mailboxes on the IMAP server now" (TASK-071, ADR-086). Payload: mailbox ids,
 * comma-separated, nothing else. Sent by the api (`POST /api/v1/mailboxes/sync-now`); the worker process that owns a
 * listed mailbox wakes its sync loop. A notice nobody hears (no worker listening at that moment) is lost; the regular
 * poll still runs.
 */
export const SYNC_NOW_CHANNEL = "dt_sync_now";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 8000 bytes is Postgres' payload limit; 100 ids (36 + 1 bytes) stay far below it. */
const MAX_IDS = 100;

/** The mailbox ids in a `dt_sync_now` payload; anything that is not a list of uuids gives an empty list. */
export function parseSyncNowPayload(payload: string | undefined): string[] {
  if (!payload) return [];
  const ids = payload.split(",");
  if (ids.length > MAX_IDS || !ids.every((id) => UUID.test(id))) return [];
  return [...new Set(ids)];
}

/** Sends the notice (outside a transaction it is delivered at once; inside one, at commit). Empty list: nothing. */
export async function requestSyncNow(db: Kysely<Database>, mailboxIds: readonly string[]): Promise<void> {
  const ids = [...new Set(mailboxIds)];
  if (!ids.length) return;
  if (ids.length > MAX_IDS || !ids.every((id) => UUID.test(id))) throw new Error("invalid mailbox ids");
  await sql`select pg_notify(${SYNC_NOW_CHANNEL}, ${ids.join(",")})`.execute(db);
}
