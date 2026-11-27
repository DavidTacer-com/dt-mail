import type { Database, Kysely } from "@dt-mail/db";
import { connectMailbox, ImapConnectError } from "../imap/connect.js";
import { type MailboxDirectory, MailboxNotFoundError } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { runDraftJob } from "./drafts.js";
import { claimNextJob, completeJob, retryOrFail, type ClaimedJob } from "./queue.js";

// Drains `mail_jobs` (TASK-018-2). One job at a time per runner, one IMAP connection per job. Log lines carry ids,
// kinds and codes only — never addresses, subjects or server text (DEVELOPMENT-RULES §17).

export const DRAFT_KINDS = ["draft.append", "draft.remove"] as const;

export interface RunnerDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
}

/** Runs one job; returns false when nothing was due. */
export async function runNextJob(deps: RunnerDeps): Promise<boolean> {
  const job = await claimNextJob(deps.db, DRAFT_KINDS);
  if (!job) return false;
  await runClaimed(deps, job);
  return true;
}

async function runClaimed(deps: RunnerDeps, job: ClaimedJob): Promise<void> {
  const { db, log } = deps;
  let account;
  try {
    account = await deps.directory.get(job.mailboxId);
  } catch (error) {
    // Mailbox gone, paused (auth_failed) or its credential unreadable: retry later (a sign-in may fix it).
    const code = error instanceof MailboxNotFoundError ? "mailbox_unavailable" : "credential_unavailable";
    const outcome = await retryOrFail(db, job, code);
    log({ msg: "mail job not run", jobId: job.id, kind: job.kind, code, outcome });
    return;
  }
  let client;
  try {
    client = await connectMailbox(account);
  } catch (error) {
    const code = error instanceof ImapConnectError ? `imap_${error.kind}` : "imap_connect";
    const outcome = await retryOrFail(db, job, code);
    log({ msg: "mail job not run", jobId: job.id, kind: job.kind, code, outcome });
    return;
  }
  try {
    const result = await runDraftJob(db, client, account, job);
    await completeJob(db, job.id);
    log({ msg: "mail job done", jobId: job.id, kind: job.kind, result });
  } catch (error) {
    // A message the composer cannot build (TypeError from @dt-mail/mime) will not build on a retry either.
    const permanent = error instanceof TypeError;
    const code = permanent ? "invalid_message" : "imap_command";
    const outcome = await retryOrFail(db, job, code, permanent);
    log({ msg: "mail job failed", jobId: job.id, kind: job.kind, code, outcome });
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export interface MailJobRunner {
  stop(): Promise<void>;
}

/** Polls every `intervalMs` (default 2 s) and drains due jobs until none is left. */
export function startMailJobRunner(deps: RunnerDeps, intervalMs = 2_000): MailJobRunner {
  let stopped = false;
  let current: Promise<void> = Promise.resolve();
  const tick = async () => {
    try {
      while (!stopped && (await runNextJob(deps)));
    } catch (error) {
      deps.log({ msg: "mail job runner error", errorClass: error instanceof Error ? error.name : "unknown" });
    }
  };
  const timer = setInterval(() => {
    current = current.then(tick);
  }, intervalMs);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}
