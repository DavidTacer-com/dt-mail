import { purgeMailboxData, type Database, type Kysely } from "@dt-mail/db";
import type { Log } from "../worker.js";

// Background deletion of cached mail data (TASK-023-2, ADR-045). The api marks a removed mailbox `removing` and drops
// its lease and credential; this loop deletes its rows in batches (`purgeMailboxData`) and finally the row. Log lines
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

export interface Maintenance {
  stop(): Promise<void>;
}

/** Runs the purges on a timer; never two passes at once; a failed pass is logged and the next one runs on time. */
export function startMaintenance(deps: { db: Kysely<Database>; log: Log }, options: { removedEveryMs?: number } = {}): Maintenance {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const every = options.removedEveryMs ?? REMOVED_EVERY_MS;
  const pass = async () => {
    try {
      await purgeRemovedMailboxes(deps.db, deps.log);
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
