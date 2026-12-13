import { purgeMailboxData, purgeOrphanUploads, sql, type Database, type Kysely, type OrphanUploadOptions } from "@dt-mail/db";
import type { Log } from "../worker.js";
import { failPausedScheduledSends } from "../jobs/send.js";

// Background deletion of cached mail data (TASK-023-2, ADR-046). The api marks a removed mailbox `removing` and drops
// its lease and credential; this loop deletes its rows in batches (`purgeMailboxData`) and finally the row. Hourly it
// also purges the cache of further mailboxes paused for 7 days (TASK-023-3, ADR-048) and removes orphan uploads
// (TASK-044, ADR-066); every pass it fails scheduled sends due on a paused mailbox (TASK-065). Log lines
// carry ids and counts only (DEVELOPMENT-RULES §17), never an address.

/** How often removed mailboxes are looked for (default 10 s: the rows go within seconds of the removal). */
export const REMOVED_EVERY_MS = 10_000;

/** Purges up to `max` removed mailboxes, oldest removal first; returns how many were finished. */
export async function purgeRemovedMailboxes(db: Kysely<Database>, log: Log, options: { max?: number } = {}): Promise<number> {
  const rows = await db
    .selectFrom("mailboxes")
    .select("id")
    .where("status", "=", "removing")
    .orderBy("updated_at")
    .limit(options.max ?? 10)
    .execute();
  let done = 0;
  for (const { id } of rows) {
    const started = Date.now();
    const counts = await purgeMailboxData(db, id);
    // null: another worker is purging it right now (row locked) or it is gone already.
    if (!counts) continue;
    done++;
    log({ msg: "mailbox removed", mailboxId: id, ...counts, ms: Date.now() - started });
  }
  return done;
}

/** A further mailbox paused this long has its cached mail purged (Owner decision 2026-11-28, ADR-048). */
export const PAUSED_PURGE_AFTER_MS = 7 * 24 * 3_600_000;
/** How often paused mailboxes are looked at (hourly is precise enough for a 7-day rule). */
export const PAUSED_EVERY_MS = 3_600_000;

/**
 * Purges the cached mail of further mailboxes paused by a refused password (`auth_failed`) for `afterMs` (7 days): rows
 * of messages, threads, folders, drafts and jobs go; the mailbox row, its credential and server stay, so a new password
 * (`PATCH /mailboxes/:id`) resumes it and the sync fetches the mail again. Never a primary or other sign-in mailbox (ADR-052,
 * ADR-037). Returns how many were purged; logs ids and counts only.
 */
export async function purgePausedMailboxes(db: Kysely<Database>, log: Log, options: { afterMs?: number; max?: number } = {}): Promise<number> {
  const after = (options.afterMs ?? PAUSED_PURGE_AFTER_MS) / 1000;
  const rows = await db
    .selectFrom("mailboxes as m")
    .innerJoin("users as u", "u.id", "m.user_id")
    .select("m.id")
    .where("m.status", "=", "auth_failed")
    .where("m.is_primary", "=", false)
    // Every sign-in identity (an earlier primary, ADR-052) is kept like the primary.
    .where("m.sign_in", "=", false)
    .where((eb) => eb.or([eb("u.primary_mailbox_id", "is", null), eb("u.primary_mailbox_id", "<>", eb.ref("m.id"))]))
    .where("m.cache_purged_at", "is", null)
    .where("m.paused_at", "<=", sql<Date>`now() - make_interval(secs => ${after})`)
    .orderBy("m.paused_at")
    .limit(options.max ?? 10)
    .execute();
  let done = 0;
  for (const { id } of rows) {
    const started = Date.now();
    const counts = await purgeMailboxData(db, id, { keepMailbox: true });
    // null: resumed meanwhile (a new password) or another worker is on it.
    if (!counts) continue;
    done++;
    log({ msg: "paused mailbox cache purged", mailboxId: id, ...counts, ms: Date.now() - started });
  }
  return done;
}

/** How often orphan uploads are looked for (TASK-044); the grace period is 24 h, so hourly is precise enough. */
export const UPLOADS_EVERY_MS = 3_600_000;
/** Passes of `purgeOrphanUploads` per run at most (each reads up to 500 candidates). */
const UPLOAD_PASSES = 20;

/**
 * Deletes orphan uploads (TASK-044, ADR-066): older than the grace period and listed by no live draft, no draft deleted
 * within it and no draft being sent. Repeats while a pass removes something. Logs user ids and counts only, never a
 * file name. Returns how many uploads went.
 */
export async function purgeOrphanUploadsLogged(db: Kysely<Database>, log: Log, options: OrphanUploadOptions = {}): Promise<number> {
  let total = 0;
  for (let i = 0; i < UPLOAD_PASSES; i++) {
    const started = Date.now();
    const pass = await purgeOrphanUploads(db, options);
    for (const r of pass.removed) log({ msg: "orphan uploads removed", userId: r.userId, uploads: r.uploads, bytes: r.bytes, ms: Date.now() - started });
    const n = pass.removed.reduce((sum, r) => sum + r.uploads, 0);
    total += n;
    if (n === 0) break;
  }
  return total;
}

export interface Maintenance {
  stop(): Promise<void>;
}

/** Runs the purges on a timer; never two passes at once; a failed pass is logged and the next one runs on time. */
export function startMaintenance(deps: { db: Kysely<Database>; log: Log }, options: { removedEveryMs?: number; pausedEveryMs?: number; uploadsEveryMs?: number } = {}): Maintenance {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const every = options.removedEveryMs ?? REMOVED_EVERY_MS;
  const pausedEvery = options.pausedEveryMs ?? PAUSED_EVERY_MS;
  const uploadsEvery = options.uploadsEveryMs ?? UPLOADS_EVERY_MS;
  let pausedAt = 0;
  let uploadsAt = 0;
  const pass = async () => {
    try {
      await purgeRemovedMailboxes(deps.db, deps.log);
      // Every pass (10 s): a scheduled send due on a paused mailbox fails close to its time (TASK-065).
      for (const id of await failPausedScheduledSends(deps.db)) deps.log({ msg: "scheduled send failed", outboxId: id, code: "mailbox_paused" });
      if (Date.now() - pausedAt >= pausedEvery) {
        pausedAt = Date.now();
        await purgePausedMailboxes(deps.db, deps.log);
      }
      if (Date.now() - uploadsAt >= uploadsEvery) {
        uploadsAt = Date.now();
        await purgeOrphanUploadsLogged(deps.db, deps.log);
      }
    } catch (error) {
      deps.log({ msg: "maintenance pass failed", errorClass: error instanceof Error ? error.name : "unknown" });
    }
    if (!stopped) timer = setTimeout(() => (current = pass()), every);
  };
  timer = setTimeout(() => (current = pass()), 0);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
