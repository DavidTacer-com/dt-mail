import { sql, type Database, type Kysely } from "@dt-mail/db";
import { revertPendingMoves } from "./moves.js";
import { revertPendingFlags } from "./writeback.js";
import { finishFailedSend } from "./send.js";

// The worker side of `mail_jobs` (TASK-018-2, sync-engine.md §Mail jobs): claim a due job (at most one running per
// mailbox), then complete it, retry it with backoff or fail it for good. A job left running by a dead worker is
// queued again after the lease.

export const RUNNING_LEASE_MS = 10 * 60_000;

/**
 * The state a job goes back to instead of `queued` when a queued twin (same mailbox and dedupe key, debounced work that
 * arrived while this one ran) exists: the twin carries the work, this one ends `done` with code `superseded`. Without
 * this the partial unique index on queued dedupe keys refused the update, the job stayed `running`, and after its lease
 * the recovery in the claim transaction failed for every mailbox (TASK-013-1 review, blocker).
 */
const twin = sql<boolean>`(mail_jobs.dedupe_key is not null and exists (select 1 from mail_jobs q where q.mailbox_id = mail_jobs.mailbox_id
  and q.dedupe_key = mail_jobs.dedupe_key and q.state = 'queued' and q.id <> mail_jobs.id))`;
const requeueState = sql<"queued" | "done">`case when ${twin} then 'done' else 'queued' end`;
const requeueCode = (code: string) => sql<string>`case when ${twin} then 'superseded' else ${code.slice(0, 100)} end`;
export const MAX_ATTEMPTS = 5;
/** 30 s, 1 min, 2 min, 4 min … */
export const backoffMs = (attempts: number) => 30_000 * 2 ** Math.max(0, attempts - 1);

export interface ClaimedJob {
  id: string;
  tenantId: string;
  mailboxId: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/**
 * Claims the oldest due queued job of the given kinds whose mailbox has no running job. One claim at a time per
 * database (a transaction-level advisory lock), so two workers never start jobs of the same mailbox together.
 */
export async function claimNextJob(db: Kysely<Database>, kinds: readonly string[], mailboxIds?: readonly string[]): Promise<ClaimedJob | null> {
  // `mailboxIds`: only jobs of mailboxes this worker owns (TASK-012-2 leases); an empty list claims nothing.
  if (mailboxIds && !mailboxIds.length) return null;
  const revert: [string, string, string][] = [];
  const claimed = await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended('mail_jobs:claim', 0))`.execute(trx);
    // Abandoned by a dead worker (no heartbeat for the lease): back to the queue, or failed when its attempts are used.
    const recovered = await trx
      .updateTable("mail_jobs")
      .set({
        state: sql`case when attempts >= ${MAX_ATTEMPTS} then 'failed' when ${twin} then 'done' else 'queued' end`,
        last_error_code: sql`case when attempts < ${MAX_ATTEMPTS} and ${twin} then 'superseded' else 'lease_expired' end`,
        updated_at: sql`now()`,
      })
      .where("state", "=", "running")
      .where("updated_at", "<", sql<Date>`now() - make_interval(secs => ${RUNNING_LEASE_MS / 1000})`)
      .returning(["kind", "state", "payload", "tenant_id", "mailbox_id"])
      .execute();
    // A send failed this way ends its outbox row too (TASK-019-2), so the draft does not stay frozen.
    for (const j of recovered) if (j.state === "failed" && j.kind === "outbox.send") await finishFailedSend(trx, j.payload.outboxId, "lease_expired");
    // A flag write-back given up this way: reverted after this transaction (outside the global claim lock, which must not
    // wait behind thread locks; review round 1).
    for (const j of recovered) if (j.state === "failed" && (j.kind === "writeback.flags" || j.kind === "writeback.moves")) revert.push([j.kind, j.tenant_id, j.mailbox_id]);
    let pick = trx
      .selectFrom("mail_jobs as j")
      .select("j.id")
      .where("j.state", "=", "queued")
      .where("j.run_after", "<=", sql<Date>`now()`)
      .where("j.kind", "in", [...kinds])
      .where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom("mail_jobs as r").select("r.id").whereRef("r.mailbox_id", "=", "j.mailbox_id").where("r.state", "=", "running"))),
      )
      .orderBy("j.run_after")
      .orderBy("j.created_at")
      .limit(1);
    if (mailboxIds) pick = pick.where("j.mailbox_id", "in", [...mailboxIds]);
    const next = await pick.executeTakeFirst();
    if (!next) return null;
    const row = await trx
      .updateTable("mail_jobs")
      .set({ state: "running", attempts: sql<number>`attempts + 1`, updated_at: sql`now()` })
      .where("id", "=", next.id)
      .returning(["id", "tenant_id", "mailbox_id", "kind", "payload", "attempts"])
      .executeTakeFirstOrThrow();
    return { id: row.id, tenantId: row.tenant_id, mailboxId: row.mailbox_id, kind: row.kind, payload: row.payload, attempts: row.attempts };
  });
  for (const [kind, tenantId, mailboxId] of revert) {
    if (kind === "writeback.moves") await revertPendingMoves(db, tenantId, mailboxId);
    else await revertPendingFlags(db, tenantId, mailboxId);
  }
  return claimed;
}

// Every update below names the claim (state running + the attempt number it was claimed with): a run whose lease
// expired and that was claimed again cannot overwrite the newer run's outcome.
export async function completeJob(db: Kysely<Database>, job: ClaimedJob): Promise<void> {
  await db
    .updateTable("mail_jobs")
    .set({ state: "done", last_error_code: null, updated_at: sql`now()` })
    .where("id", "=", job.id)
    .where("state", "=", "running")
    .where("attempts", "=", job.attempts)
    .execute();
}

/** Keeps the claim alive while a long job runs (APPEND of a large draft). */
export async function heartbeat(db: Kysely<Database>, job: ClaimedJob): Promise<void> {
  await db.updateTable("mail_jobs").set({ updated_at: sql`now()` }).where("id", "=", job.id).where("state", "=", "running").where("attempts", "=", job.attempts).execute();
}

/**
 * Puts the job back without counting the attempt (its mailbox is paused or unavailable, nothing was tried on the
 * server): it runs again after `delayMs`, and as soon as the mailbox works, however long that takes.
 */
export async function deferJob(db: Kysely<Database>, job: ClaimedJob, code: string, delayMs: number): Promise<void> {
  await db
    .updateTable("mail_jobs")
    .set({ state: requeueState, attempts: sql<number>`attempts - 1`, last_error_code: requeueCode(code), run_after: sql<Date>`now() + make_interval(secs => ${delayMs / 1000})`, updated_at: sql`now()` })
    .where("id", "=", job.id)
    .where("state", "=", "running")
    .where("attempts", "=", job.attempts)
    .execute();
}

/** Retries with backoff until MAX_ATTEMPTS, then `failed`. `code` is a short code, never server text. */
/** `lost`: this run no longer holds the claim (lease expired, claimed again): nothing was changed. */
export async function retryOrFail(db: Kysely<Database>, job: ClaimedJob, code: string, permanent = false): Promise<"retry" | "failed" | "lost"> {
  const failed = permanent || job.attempts >= MAX_ATTEMPTS;
  const r = await db
    .updateTable("mail_jobs")
    .set({
      state: failed ? "failed" : requeueState,
      last_error_code: failed ? code.slice(0, 100) : requeueCode(code),
      run_after: failed ? sql`run_after` : sql<Date>`now() + make_interval(secs => ${backoffMs(job.attempts) / 1000})`,
      updated_at: sql`now()`,
    })
    .where("id", "=", job.id)
    .where("state", "=", "running")
    .where("attempts", "=", job.attempts)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) === 0) return "lost";
  return failed ? "failed" : "retry";
}
