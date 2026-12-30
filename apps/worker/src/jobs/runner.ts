import { enqueueMailJob, RULES_APPLY, sql, type Database, type Kysely } from "@dt-mail/db";
import { applyQueuedRules } from "../envelopes/incremental.js";
import { MimeBuildError } from "@dt-mail/mime";
import { connectMailbox, ImapConnectError, isRefusedPassword } from "../imap/connect.js";
import { type MailboxAccount, type MailboxDirectory, MailboxNotFoundError } from "../mailbox/account.js";
import type { ImapFlow } from "imapflow";
import type { Log } from "../worker.js";
import { DraftTooLargeError, runDraftJob } from "./drafts.js";
import { runExpungeWriteback, WRITEBACK_EXPUNGE } from "./expunge.js";
import { failForwardCopies, FORWARD_FETCH, runForwardJob } from "./forward.js";
import { MoveUnsupportedError, revertPendingMoves, runMoveWriteback, WRITEBACK_MOVES } from "./moves.js";
import { revertPendingFlags, runFlagWriteback, WRITEBACK_FLAGS } from "./writeback.js";
import { ClaimLostError, finishFailedSend, nodemailerSubmit, NotDueError, runSendJob, SendInvalidError, SmtpAuthError, SmtpRejectedError, SmtpUnknownError, type SmtpSubmit } from "./send.js";
import { claimNextJob, completeJob, deferJob, heartbeat, retryOrFail, type ClaimedJob } from "./queue.js";
import { recordWriteTargets } from "./targets.js";
import { AUTO_REPLY_SEND } from "../auto-reply/queue.js";
import { runAutoReplyJob } from "../auto-reply/send.js";

/** A paused or unavailable mailbox is looked at again after this; attempts are not counted meanwhile. */
export const DEFER_MS = 5 * 60_000;
const HEARTBEAT_MS = 60_000;

// Drains `mail_jobs` (TASK-018-2). One job at a time per runner, one IMAP connection per job. Log lines carry ids,
// kinds and codes only — never addresses, subjects or server text (DEVELOPMENT-RULES §17).

export const DRAFT_KINDS = ["draft.append", "draft.remove"] as const;
export const SEND_KIND = "outbox.send";
export const JOB_KINDS = [...DRAFT_KINDS, SEND_KIND, WRITEBACK_FLAGS, WRITEBACK_MOVES, WRITEBACK_EXPUNGE, FORWARD_FETCH, RULES_APPLY, AUTO_REPLY_SEND] as const;

export interface RunnerDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  /**
   * With the sync runner (TASK-012-2): only jobs of the mailboxes this process owns and that are not busy right now, each
   * run under the same per-mailbox lock as the sync, so a job and a sync step never work on one mailbox at the same time
   * and the job runner never waits behind a long sync of one mailbox (review round 1).
   */
  scope?: {
    owned(): string[];
    busy(mailboxId: string): boolean;
    withMailbox<T>(mailboxId: string, fn: () => Promise<T>): Promise<T>;
    /**
     * TASK-012c: called after a job that wrote into folders (APPEND, MOVE/COPY target), still under the mailbox lock and
     * after the job's connection is closed: brings those folders into the cache now. Never throws.
     */
    syncWrites?(mailboxId: string, paths: string[], created: string[]): Promise<void>;
  };
  /** SMTP submission (tests may replace it); default nodemailer. */
  submit?: SmtpSubmit;
  /** IMAP connection (tests may hide capabilities); default `connectMailbox`. */
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

/** Retry or fail; a send that ends for good also ends its outbox row (never left `sending`, the draft frozen). */
async function failOrRetry(db: Kysely<Database>, job: ClaimedJob, code: string, permanent = false): Promise<"retry" | "failed" | "lost"> {
  const outcome = await retryOrFail(db, job, code, permanent);
  // Only the run that still holds the claim may end the send: a run that lost it leaves the outbox to the new owner.
  if (outcome === "failed" && job.kind === SEND_KIND) await finishFailedSend(db, job.payload.outboxId, code);
  // A flag write-back given up: the cache goes back to the server's state (ADR-031).
  if (outcome === "failed" && job.kind === WRITEBACK_FLAGS) await revertPendingFlags(db, job.tenantId, job.mailboxId);
  if (outcome === "failed" && job.kind === WRITEBACK_MOVES) await revertPendingMoves(db, job.tenantId, job.mailboxId);
  if (outcome === "failed" && job.kind === FORWARD_FETCH) await failForwardCopies(db, job.tenantId, job.payload.draftId);
  return outcome;
}

/** Runs one job; returns false when nothing was due. */
export async function runNextJob(deps: RunnerDeps): Promise<boolean> {
  const job = await claimNextJob(deps.db, JOB_KINDS, deps.scope?.owned().filter((id) => !deps.scope!.busy(id)));
  if (!job) return false;
  if (deps.scope) await deps.scope.withMailbox(job.mailboxId, () => runClaimed(deps, job));
  else await runClaimed(deps, job);
  return true;
}

async function runClaimed(deps: RunnerDeps, job: ClaimedJob): Promise<void> {
  const { db, log } = deps;
  // Queued rule decisions (TASK-060): database only, no IMAP login; the move and flag jobs it queues write the server.
  if (job.kind === RULES_APPLY) {
    try {
      const result = await applyQueuedRules(db, { tenantId: job.tenantId, mailboxId: job.mailboxId });
      await completeJob(db, job);
      log({ msg: "mail job done", jobId: job.id, kind: job.kind, result });
    } catch (error) {
      const outcome = await failOrRetry(db, job, "rules_apply");
      log({ msg: "mail job failed", jobId: job.id, kind: job.kind, code: "rules_apply", outcome, errorClass: error instanceof Error ? error.name : "unknown" });
    }
    return;
  }
  let account;
  try {
    account = await deps.directory.get(job.mailboxId);
  } catch (error) {
    // Mailbox gone, paused (auth_failed) or its credential unreadable: nothing was tried on the server. Deferred
    // without counting an attempt, so the job runs once a sign-in has fixed the mailbox (ADR-012).
    const code = error instanceof MailboxNotFoundError ? "mailbox_unavailable" : "credential_unavailable";
    await deferJob(db, job, code, DEFER_MS);
    log({ msg: "mail job deferred", jobId: job.id, kind: job.kind, code });
    return;
  }
  // Automatic replies (TASK-083): SMTP only, no IMAP login.
  if (job.kind === AUTO_REPLY_SEND) {
    await runAutoReplyClaimed(deps, job, account);
    return;
  }
  let client;
  try {
    client = await (deps.connect ?? connectMailbox)(account);
  } catch (error) {
    const code = error instanceof ImapConnectError ? `imap_${error.kind}` : "imap_connect";
    if (isRefusedPassword(error)) {
      // The server refused the stored password: pause the mailbox like the sync does (ADR-012) instead of logging in
      // again on every retry (server lockouts, fail2ban). The job waits for the next sign-in.
      await db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", job.mailboxId).where("status", "=", "active").execute();
      await deferJob(db, job, code, DEFER_MS);
      log({ msg: "mail job deferred", jobId: job.id, kind: job.kind, code });
      return;
    }
    const outcome = await failOrRetry(db, job, code);
    log({ msg: "mail job not run", jobId: job.id, kind: job.kind, code, outcome });
    return;
  }
  const targets = recordWriteTargets(client);
  const beat = setInterval(() => void heartbeat(db, job).catch(() => undefined), HEARTBEAT_MS);
  try {
    const result =
      job.kind === SEND_KIND ? await runSendJob({ db, submit: deps.submit ?? nodemailerSubmit }, client, account, job)
      : job.kind === WRITEBACK_FLAGS ? await runFlagWriteback(db, client, account, job)
      : job.kind === WRITEBACK_MOVES ? await runMoveWriteback(db, client, account, job, log)
      : job.kind === WRITEBACK_EXPUNGE ? await runExpungeWriteback(db, client, account, job)
      : job.kind === FORWARD_FETCH ? await runForwardJob(db, client, account, job)
      : await runDraftJob(db, client, account, job);
    await completeJob(db, job);
    log({ msg: "mail job done", jobId: job.id, kind: job.kind, result });
  } catch (error) {
    if (error instanceof NotDueError) {
      await deferJob(db, job, "not_due", error.delayMs);
      return;
    }
    if (error instanceof ClaimLostError) {
      log({ msg: "mail job claim lost", jobId: job.id, kind: job.kind });
      return; // another run owns the job and its outbox row now
    }
    if (error instanceof SmtpAuthError) {
      // Same rule as a refused IMAP password: pause the mailbox (no login per retry), and end this send as failed
      // rather than holding the draft frozen until some later sign-in (the user can send it again).
      await db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", job.mailboxId).where("status", "=", "active").execute();
    }
    // A message that cannot be built, is too large, was refused by SMTP (5xx), may already be out (unknown outcome),
    // has no draft or attachment, or a refused SMTP login: a retry does not help.
    const permanent = error instanceof MoveUnsupportedError || error instanceof MimeBuildError || error instanceof DraftTooLargeError || error instanceof SmtpRejectedError || error instanceof SendInvalidError || error instanceof SmtpUnknownError || error instanceof SmtpAuthError;
    const code =
      error instanceof MoveUnsupportedError ? "move_unsupported"
      : error instanceof MimeBuildError ? "invalid_message"
      : error instanceof DraftTooLargeError ? "message_too_large"
      : error instanceof SmtpRejectedError ? "smtp_rejected"
      : error instanceof SmtpUnknownError ? "smtp_unknown"
      : error instanceof SmtpAuthError ? "smtp_auth"
      : error instanceof SendInvalidError ? "draft_missing"
      : job.kind === SEND_KIND ? "send_step"
      : "imap_command";
    const outcome = await failOrRetry(db, job, code, permanent);
    log({ msg: "mail job failed", jobId: job.id, kind: job.kind, code, outcome, errorClass: error instanceof Error ? error.name : "unknown" });
  } finally {
    clearInterval(beat);
    await client.logout().catch(() => client.close());
    // Whatever the outcome: a message that reached the server (a send whose later step failed, too) shows up now.
    if (targets.paths.size && deps.scope?.syncWrites) await deps.scope.syncWrites(job.mailboxId, [...targets.paths], [...targets.created]);
  }
}

async function runAutoReplyClaimed(deps: RunnerDeps, job: ClaimedJob, account: MailboxAccount): Promise<void> {
  const { db, log } = deps;
  try {
    const result = await runAutoReplyJob({ db, submit: deps.submit ?? nodemailerSubmit }, account);
    await completeJob(db, job);
    // More queued than one run sends: the next run follows at once.
    if (result.more) await enqueueMailJob(db, { tenantId: job.tenantId, mailboxId: job.mailboxId, kind: AUTO_REPLY_SEND, payload: {}, dedupeKey: `autoreply:${job.mailboxId}` });
    log({ msg: "mail job done", jobId: job.id, kind: job.kind, result });
  } catch (error) {
    if (error instanceof SmtpAuthError) {
      // As for a send: pause the mailbox (no login per retry); the queued replies wait for the next sign-in.
      await db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", job.mailboxId).where("status", "=", "active").execute();
      await deferJob(db, job, "smtp_auth", DEFER_MS);
      log({ msg: "mail job deferred", jobId: job.id, kind: job.kind, code: "smtp_auth" });
      return;
    }
    const outcome = await failOrRetry(db, job, "auto_reply");
    log({ msg: "mail job failed", jobId: job.id, kind: job.kind, code: "auto_reply", outcome, errorClass: error instanceof Error ? error.name : "unknown" });
  }
}

export interface MailJobRunner {
  stop(): Promise<void>;
}

/** Drains due jobs, then waits `intervalMs` (default 2 s) before looking again; never two passes at once. */
export function startMailJobRunner(deps: RunnerDeps, intervalMs = 2_000): MailJobRunner {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const pass = async () => {
    try {
      while (!stopped && (await runNextJob(deps)));
    } catch (error) {
      deps.log({ msg: "mail job runner error", errorClass: error instanceof Error ? error.name : "unknown" });
    }
    if (!stopped) timer = setTimeout(schedule, intervalMs);
  };
  const schedule = () => {
    current = pass();
  };
  timer = setTimeout(schedule, intervalMs);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
