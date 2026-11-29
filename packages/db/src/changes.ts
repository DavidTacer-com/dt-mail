import { sql, type Kysely } from "kysely";
import type { ChangeEntity, ChangeOp, Database } from "./schema.js";

export interface ChangeInput {
  tenantId: string;
  userId: string;
  entity: ChangeEntity;
  entityId: string;
  op: ChangeOp;
}

/**
 * Postgres NOTIFY channel of "user X has changes up to seq N" (TASK-017, ADR-042). Payload `<tenant>:<user>:<seq>`, never
 * mail content. Sent inside the writer's transaction, so Postgres delivers it only after commit, in commit order.
 */
export const CHANGES_CHANNEL = "dt_changes";

export interface ChangeNotice {
  tenantId: string;
  userId: string;
  seq: string;
}

const NOTICE = /^([0-9a-f-]{36}):([0-9a-f-]{36}):([0-9]{1,19})$/;

/** The notice in a `dt_changes` payload, or null for anything else. */
export function parseChangeNotice(payload: string | undefined): ChangeNotice | null {
  const m = NOTICE.exec(payload ?? "");
  return m ? { tenantId: m[1]!, userId: m[2]!, seq: m[3]! } : null;
}

async function notify(db: Kysely<Database>, n: ChangeNotice): Promise<void> {
  await sql`select pg_notify(${CHANGES_CHANNEL}, ${`${n.tenantId}:${n.userId}:${n.seq}`})`.execute(db);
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
 * goes through this function (or `recordChanges`); a raw insert would skip the lock and the realtime notice.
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
  await notify(db, { tenantId: change.tenantId, userId: change.userId, seq: row.seq });
  return row.seq;
}

/**
 * Appends many change records in one go (sync batches touch hundreds of messages): the same per-user locks as
 * `recordChange`, taken once per user in ascending lock-key order, then bulk inserts in input order. Repeats of the same
 * entity + id are collapsed to the last one (its op wins, at the position of its last occurrence), so a thread that is
 * upserted and then deleted in one transaction ends as one `delete`. Call it as the last step of the transaction: the
 * locks are held until commit.
 */
export async function recordChanges(db: Kysely<Database>, changes: readonly ChangeInput[]): Promise<void> {
  if (!changes.length) return;
  if (!db.isTransaction) return db.transaction().execute((trx) => recordChanges(trx, changes));
  const last = new Map<string, ChangeInput>();
  for (const c of changes) {
    const key = `${c.tenantId}|${c.userId}|${c.entity}|${c.entityId}`;
    last.delete(key);
    last.set(key, c);
  }
  const rows = [...last.values()];
  // In ascending order of the lock key itself (hashtext), not of the user id: two users whose ids hash to the same key
  // would otherwise be locked in opposite orders by two writers (review round 1).
  const users = [...new Set(rows.map((c) => c.userId))];
  await sql`select pg_advisory_xact_lock(${CHANGES_LOCK_CLASS}, k)
    from (select distinct hashtext(u) as k from unnest(${users}::text[]) as u order by 1) keys`.execute(db);
  // 5 parameters per row; stay far below the 65 535 bind-parameter limit.
  const head = new Map<string, ChangeNotice>();
  for (let i = 0; i < rows.length; i += 2000) {
    const inserted = await db
      .insertInto("changes")
      .values(rows.slice(i, i + 2000).map((c) => ({ tenant_id: c.tenantId, user_id: c.userId, entity: c.entity, entity_id: c.entityId, op: c.op })))
      .returning(["tenant_id", "user_id", "seq"])
      .execute();
    for (const r of inserted) {
      const key = `${r.tenant_id}:${r.user_id}`;
      const prev = head.get(key);
      if (!prev || BigInt(r.seq) > BigInt(prev.seq)) head.set(key, { tenantId: r.tenant_id, userId: r.user_id, seq: r.seq });
    }
  }
  // One notice per user with its highest seq of this transaction.
  for (const n of head.values()) await notify(db, n);
}
