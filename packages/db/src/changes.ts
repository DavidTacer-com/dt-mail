import { sql, type Kysely } from "kysely";
import type { ChangeEntity, ChangeOp, Database } from "./schema.js";

export interface ChangeInput {
  tenantId: string;
  userId: string;
  entity: ChangeEntity;
  entityId: string;
  op: ChangeOp;
}

/** Key space of the per-user advisory lock (two-int form, so it never meets Kysely's migration lock). */
const CHANGES_LOCK_CLASS = 0x0dc4;

/**
 * Appends a change record for GET /api/v1/sync. Call it in the same transaction as the data change it describes; it
 * opens its own transaction when given a plain Kysely.
 *
 * Takes a per-user transaction advisory lock first, so a user's changes commit in `seq` order: without it two
 * concurrent writers could commit seq 8 before seq 7, and a client that already read 8 would never see 7.
 * The lock is held until the surrounding transaction ends, so keep those transactions short. A transaction that
 * records changes for several users must call it in ascending user id order (no deadlock). Every write to `changes`
 * goes through this function; a raw insert would skip the lock.
 */
export async function recordChange(db: Kysely<Database>, change: ChangeInput): Promise<string> {
  if (!db.isTransaction) return db.transaction().execute((trx) => recordChange(trx, change));
  await sql`select pg_advisory_xact_lock(${CHANGES_LOCK_CLASS}, hashtext(${change.userId}))`.execute(db);
  const row = await db
    .insertInto("changes")
    .values({
      tenant_id: change.tenantId,
      user_id: change.userId,
      entity: change.entity,
      entity_id: change.entityId,
      op: change.op,
    })
    .returning("seq")
    .executeTakeFirstOrThrow();
  return row.seq;
}
