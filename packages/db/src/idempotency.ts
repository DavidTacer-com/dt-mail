import type { Kysely } from "kysely";
import type { Database } from "./schema.js";

/** Deletes idempotency rows past `expires_at`; returns the number removed. Scheduling it is TASK-024. */
export async function deleteExpiredIdempotencyKeys(db: Kysely<Database>, now: Date = new Date()): Promise<number> {
  const result = await db.deleteFrom("idempotency_keys").where("expires_at", "<=", now).executeTakeFirst();
  return Number(result.numDeletedRows);
}
