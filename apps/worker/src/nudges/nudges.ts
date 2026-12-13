import { nudgeSkipReason } from "@dt-mail/core";
import { clearStaleNudges, nudgeCandidates, NUDGE_BATCH, storeNudgeVerdicts, type Database, type Kysely, type NudgeVerdict } from "@dt-mail/db";
import type { Log } from "../worker.js";

// Reply reminders (TASK-064, ADR-082): every few minutes the worker judges the own sent messages that just became due
// (`nudgeCandidates`: newest of their conversation, in Sent, N days old, not in Trash/Spam, not judged before), stores a
// row per message (active or skipped with a reason), and clears active ones whose conversation moved on. Bounded: one
// pass reads at most `NUDGE_BATCH` candidates; a full batch runs again at once, up to `NUDGE_PASSES`. Log lines carry
// counts only.

/** How often the pass runs. A reminder appears at most this late; the days are what matters. */
export const NUDGES_EVERY_MS = 5 * 60_000;
const NUDGE_PASSES = 10;

/** One run: judges due candidates (in batches) and clears stale reminders. */
export async function runNudges(db: Kysely<Database>, log: Log, options: { batch?: number } = {}): Promise<{ active: number; skipped: number; cleared: number }> {
  const batch = options.batch ?? NUDGE_BATCH;
  const started = Date.now();
  let active = 0;
  let skipped = 0;
  for (let i = 0; i < NUDGE_PASSES; i++) {
    const candidates = await nudgeCandidates(db, batch);
    if (!candidates.length) break;
    const own = await ownAddresses(db, [...new Set(candidates.map((c) => c.user_id))]);
    const verdicts: NudgeVerdict[] = candidates.map((c) => ({
      candidate: c,
      reason: nudgeSkipReason({ to: c.to_addrs, cc: c.cc_addrs, bcc: c.bcc_addrs, subject: c.subject, answeredFrom: c.answered_from }, own.get(c.user_id) ?? new Set()),
    }));
    const stored = await storeNudgeVerdicts(db, verdicts);
    active += stored.active;
    skipped += stored.skipped;
    if (candidates.length < batch) break;
  }
  const cleared = await clearStaleNudges(db);
  if (active || skipped || cleared) log({ msg: "reply nudges", active, skipped, cleared, ms: Date.now() - started });
  return { active, skipped, cleared };
}

/** Each user's own addresses (all their mailboxes), lower case. */
async function ownAddresses(db: Kysely<Database>, userIds: string[]): Promise<Map<string, Set<string>>> {
  const rows = await db.selectFrom("mailboxes").select(["user_id", "address"]).where("user_id", "in", userIds).execute();
  const out = new Map<string, Set<string>>();
  for (const r of rows) out.set(r.user_id, (out.get(r.user_id) ?? new Set()).add(r.address.toLowerCase()));
  return out;
}

export interface NudgeLoop {
  stop(): Promise<void>;
}

/** Runs `runNudges` on a timer; never two runs at once; a failed run is logged and the next one runs on time. */
export function startNudges(deps: { db: Kysely<Database>; log: Log }, options: { everyMs?: number } = {}): NudgeLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const every = options.everyMs ?? NUDGES_EVERY_MS;
  const pass = async () => {
    try {
      await runNudges(deps.db, deps.log);
    } catch (error) {
      deps.log({ msg: "reply nudges failed", errorClass: error instanceof Error ? error.name : "unknown" });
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
