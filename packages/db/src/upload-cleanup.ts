import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

// Orphan upload cleanup (TASK-044, ADR-066). Composer uploads and forward copies (ADR-054) are rows in `uploads` that a
// draft lists in `attachment_ids`; nothing removed them when the draft was discarded or sent, the file was taken off a
// draft, or the composer closed before a save, so they kept counting toward the 250 MB quota. The worker's maintenance
// loop calls `purgeOrphanUploads`, which deletes an upload only when all of these hold:
// - it is older than the grace period (24 h), so a file just uploaded and not saved into a draft yet stays;
// - no live draft lists it;
// - no draft discarded or sent within the grace period lists it (a late write-back job may still read it);
// - no draft with a scheduled or sending outbox row lists it (such a draft is never deleted, this is a second guard).
//
// Race with a draft save: the api's draft create/update reads the uploads it is given `FOR KEY SHARE` (DraftsService
// `checkRefs`) in the transaction that writes `attachment_ids`. Here, per user, the `uploads:<user>` lock (the quota
// lock of POST /uploads and forward) is taken first, then the candidate rows `FOR UPDATE SKIP LOCKED`, and only then are
// the references read, in a new statement (READ COMMITTED: a fresh snapshot). So either the save holds the row and the
// cleanup skips it, or the cleanup holds it, the save waits, finds it deleted and answers `attachmentIds unknown`;
// a draft never lists a deleted upload. The cleanup never waits on a row lock, so it cannot deadlock with a save.
// Removing the user still deletes their uploads by the foreign key; removing a mailbox deletes its drafts, and the
// uploads they listed go with the next pass after the grace period.

/** An unreferenced upload is kept this long after it was made (and after the last draft listing it was deleted). */
export const ORPHAN_UPLOAD_GRACE_MS = 24 * 3_600_000;
/** Candidates read per pass. */
export const ORPHAN_UPLOAD_BATCH = 500;

export interface OrphanUploadsRemoved {
  tenantId: string;
  userId: string;
  uploads: number;
  bytes: number;
}

export interface OrphanUploadResult {
  /** Per user with at least one upload removed: ids and counts only. */
  removed: OrphanUploadsRemoved[];
  /** Candidates left alone: locked by a save in progress, or referenced again by the time they were locked. */
  skipped: number;
}

export interface OrphanUploadOptions {
  graceMs?: number;
  batch?: number;
  /** Tests only: runs with the candidate rows locked, before the references are read. */
  afterLock?: (uploadIds: string[]) => Promise<void>;
}

/**
 * Of `ids`, those some draft still needs: listed by a live draft, by one deleted less than `graceSecs` ago, or by a draft
 * with a scheduled or sending outbox row. Uses the GIN index on `attachment_ids` (`&&`).
 */
export async function referencedUploads(db: Kysely<Database>, ids: string[], graceSecs: number): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await sql<{ attachment_ids: string[] }>`
    select d.attachment_ids from drafts d
    where d.attachment_ids && ${ids}::uuid[]
      and (d.deleted_at is null
        or d.deleted_at > now() - make_interval(secs => ${graceSecs})
        or exists (select 1 from outbox o where o.draft_id = d.id and o.state in ('scheduled', 'sending')))`.execute(db);
  const wanted = new Set(ids);
  const out = new Set<string>();
  for (const r of rows.rows) for (const id of r.attachment_ids) if (wanted.has(id)) out.add(id);
  return out;
}

/** Deletes orphan uploads (see above), up to `batch` per call, oldest first. Safe to run by several workers at once. */
export async function purgeOrphanUploads(db: Kysely<Database>, options: OrphanUploadOptions = {}): Promise<OrphanUploadResult> {
  const graceSecs = (options.graceMs ?? ORPHAN_UPLOAD_GRACE_MS) / 1000;
  const batch = options.batch ?? ORPHAN_UPLOAD_BATCH;
  // Candidates without locks; each is checked again under its row lock below.
  const candidates = await sql<{ id: string; tenant_id: string; user_id: string }>`
    select u.id, u.tenant_id, u.user_id from uploads u
    where u.created_at < now() - make_interval(secs => ${graceSecs})
      and not exists (
        select 1 from drafts d
        where d.attachment_ids @> array[u.id]
          and (d.deleted_at is null
            or d.deleted_at > now() - make_interval(secs => ${graceSecs})
            or exists (select 1 from outbox o where o.draft_id = d.id and o.state in ('scheduled', 'sending'))))
    order by u.created_at
    limit ${batch}`.execute(db);
  const byUser = new Map<string, { tenantId: string; userId: string; ids: string[] }>();
  for (const c of candidates.rows) {
    const key = `${c.tenant_id}:${c.user_id}`;
    const entry = byUser.get(key) ?? { tenantId: c.tenant_id, userId: c.user_id, ids: [] };
    entry.ids.push(c.id);
    byUser.set(key, entry);
  }
  const result: OrphanUploadResult = { removed: [], skipped: 0 };
  for (const { tenantId, userId, ids } of byUser.values()) {
    const removed = await db.transaction().execute(async (trx) => {
      // The quota lock first (as POST /uploads and forward take it), so a quota check sees the rows before or after.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`uploads:${userId}`}, 0))`.execute(trx);
      const locked = await trx
        .selectFrom("uploads")
        .select("id")
        .where("id", "in", ids)
        .where("tenant_id", "=", tenantId)
        .where("user_id", "=", userId)
        .where("created_at", "<", sql<Date>`now() - make_interval(secs => ${graceSecs})`)
        .forUpdate()
        .skipLocked()
        .execute();
      const lockedIds = locked.map((r) => r.id);
      if (options.afterLock) await options.afterLock(lockedIds);
      // A new statement: a save that committed while we waited for the locks is seen here.
      const refs = await referencedUploads(trx, lockedIds, graceSecs);
      const orphans = lockedIds.filter((id) => !refs.has(id));
      result.skipped += ids.length - orphans.length;
      if (!orphans.length) return { uploads: 0, bytes: 0 };
      const gone = await trx.deleteFrom("uploads").where("id", "in", orphans).returning("size").execute();
      return { uploads: gone.length, bytes: gone.reduce((n, r) => n + r.size, 0) };
    });
    if (removed.uploads) result.removed.push({ tenantId, userId, ...removed });
  }
  return result;
}
