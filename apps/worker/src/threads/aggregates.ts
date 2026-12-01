import { sql, THREAD_AGGREGATE_VERSION, type Database, type Kysely } from "@dt-mail/db";
import { recordMailChanges } from "../changes.js";
import { describeError } from "../folders/sync.js";
import type { Log } from "../worker.js";
import { lockThreads, refreshThreads } from "./assign.js";

/** Threads checked per transaction; only those with a draft are recomputed (the rest cannot change). */
export const AGGREGATE_REBUILD_BATCH = 2000;

export interface AggregateRebuildResult {
  /** Threads brought to the current version. */
  scanned: number;
  /** Threads whose sort time or snippet changed (these produce change records). */
  changed: number;
}

/**
 * Recomputes the list columns of threads computed with older rules (`aggregate_version < THREAD_AGGREGATE_VERSION`,
 * ADR-063): before version 1 a draft set the sort time and the snippet. One batch per call, in one transaction;
 * resumable (progress lives in the rows). Only threads holding a draft can differ, so only those are recomputed; the rest
 * just get the version. Changed threads are written as change records (the lists refetch them). Database only, no IMAP;
 * logs counts, never snippet text.
 */
export async function rebuildThreadAggregates(deps: { db: Kysely<Database>; log: Log }, mailboxId: string, options: { limit?: number } = {}): Promise<AggregateRebuildResult> {
  const started = Date.now();
  try {
    const result = await deps.db.transaction().execute(async (trx) => {
      const mailbox = await trx.selectFrom("mailboxes").select(["id", "tenant_id"]).where("id", "=", mailboxId).executeTakeFirst();
      if (!mailbox) return { scanned: 0, changed: 0 };
      const ref = { tenantId: mailbox.tenant_id, mailboxId };
      await lockThreads(trx, mailboxId); // before the thread rows (lock order, see lockThreads)
      const rows = await trx
        .selectFrom("threads")
        .select("id")
        .where("tenant_id", "=", ref.tenantId)
        .where("mailbox_id", "=", mailboxId)
        .where("aggregate_version", "<", THREAD_AGGREGATE_VERSION)
        .orderBy("id")
        .limit(options.limit ?? AGGREGATE_REBUILD_BATCH)
        .execute();
      if (!rows.length) return { scanned: 0, changed: 0 };
      const ids = rows.map((r) => r.id);
      const withDrafts = await sql<{ id: string; last_message_at: Date | null; snippet: string | null }>`
        select t.id, t.last_message_at, t.snippet from threads t
        where t.id = any(${ids}::uuid[]) and t.mailbox_id = ${mailboxId}
          and exists (select 1 from messages m where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and m.draft)`.execute(trx);
      const before = new Map(withDrafts.rows.map((r) => [r.id, r]));
      const refreshed = await refreshThreads(trx, ref, [...before.keys()]);
      await trx.updateTable("threads").set({ aggregate_version: THREAD_AGGREGATE_VERSION }).where("id", "in", ids).where("mailbox_id", "=", mailboxId).where("aggregate_version", "<", THREAD_AGGREGATE_VERSION).execute();
      const after = refreshed.upserted.length
        ? await trx.selectFrom("threads").select(["id", "last_message_at", "snippet"]).where("id", "in", refreshed.upserted).execute()
        : [];
      const changed = after.filter((a) => {
        const b = before.get(a.id);
        return !b || b.snippet !== a.snippet || b.last_message_at?.getTime() !== a.last_message_at?.getTime();
      });
      // Last: the per-user change lock (lock order).
      await recordMailChanges(trx, ref, { threadUpserts: changed.map((c) => c.id), threadDeletes: refreshed.deleted });
      return { scanned: ids.length, changed: changed.length };
    });
    if (result.scanned) deps.log({ msg: "thread aggregates rebuilt", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "thread aggregate rebuild failed", mailboxId, error: describeError(error), ms: Date.now() - started });
    throw error;
  }
}
