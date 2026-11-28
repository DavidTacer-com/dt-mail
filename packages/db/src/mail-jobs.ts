import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

// Generic IMAP write-back jobs (TASK-018, `mail_jobs`). Writers insert in the transaction of their data change, so a
// committed change always has its job and a rolled-back one never does. The worker claims due jobs (one running job
// per mailbox) and runs them.

export interface MailJobInput {
  tenantId: string;
  mailboxId: string;
  /** `draft.append`, `draft.remove`, … */
  kind: string;
  payload: Record<string, unknown>;
  /**
   * Debounce key: while a job with the same key is queued (not yet running) for the mailbox, the new one is merged
   * into it (kind and payload replaced, attempts reset, the earlier `run_after` kept). A running job does not block a
   * new queued one.
   */
  dedupeKey?: string;
  /** Earliest start (default now). */
  runAfter?: Date;
}

/** Queues a job; returns its id (the existing queued job's id when debounced). */
export async function enqueueMailJob(db: Kysely<Database>, job: MailJobInput): Promise<string> {
  const values = {
    tenant_id: job.tenantId,
    mailbox_id: job.mailboxId,
    kind: job.kind,
    payload: JSON.stringify(job.payload),
    dedupe_key: job.dedupeKey ?? null,
    ...(job.runAfter ? { run_after: job.runAfter } : {}),
  };
  const row = await db
    .insertInto("mail_jobs")
    .values(values)
    .onConflict((oc) =>
      oc
        .columns(["mailbox_id", "dedupe_key"])
        // Literal, not a parameter: Postgres infers the partial unique index from this predicate.
        .where("state", "=", sql.lit("queued"))
        .where("dedupe_key", "is not", null)
        // The merged job is new work: its retry state starts over, and it runs no later than the new job would.
        .doUpdateSet({
          kind: (eb) => eb.ref("excluded.kind"),
          payload: (eb) => eb.ref("excluded.payload"),
          attempts: 0,
          last_error_code: null,
          run_after: sql`least(mail_jobs.run_after, excluded.run_after)`,
          updated_at: sql`now()`,
        }),
    )
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}
