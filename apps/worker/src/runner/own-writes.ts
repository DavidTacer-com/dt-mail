import type { Database, Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { describeError, syncFolders } from "../folders/sync.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";

// TASK-012c: right after a mail job wrote into folders of a mailbox (draft or Sent copy APPENDed, move target), the
// job runner calls this under the same per-mailbox lock, so the change reaches the cache, the threads and the change
// records (`GET /api/v1/sync`) within seconds instead of at the next poll (2 min) — or, for a folder the APPEND had to
// create, at the next folder discovery (10 min; first prod use: a draft 6 minutes late).

export interface OwnWritesDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface OwnWritesResult {
  /** Folder discovery ran because a target was not a known, live, selectable folder. */
  discovered: boolean;
  /** Target folders whose initial pass ran here (created by the job). */
  initial: number;
  /** Target folders whose changes (flags, expunges) the incremental pass applied; new mail is read in every folder. */
  incremental: number;
  /** Targets left to the sync cycle: discovered now but not created by the job, or their initial pass is running. */
  deferred: number;
  /** Folders the pass found reset (UIDVALIDITY): their initial pass is the cycle's. */
  resets: number;
  /** Targets that are still not a known selectable folder after discovery (nothing to sync). */
  unknown: number;
}

async function liveFolders(db: Kysely<Database>, mailboxId: string, paths: readonly string[]) {
  return db
    .selectFrom("folders")
    .select(["id", "path", "initial_synced_at"])
    .where("mailbox_id", "=", mailboxId)
    .where("path", "in", [...paths])
    .where("missing_since", "is", null)
    .where("selectable", "=", true)
    .execute();
}

/**
 * Discovery when a target folder is not known locally (the APPEND created it, or the server has it under a path the
 * cache has not seen yet); the initial pass of a target the job itself created (empty but for our message); then one
 * incremental pass: new mail of every folder first, then flags and expunges of the target folders only (a draft's older
 * copy goes in the same pass; a message another client moved out of a target meanwhile keeps its row, review round 1).
 * A target that is new to the cache but was not created by the job, or whose initial pass is still running, may be
 * large: it is left to the sync cycle (`deferred`; the caller wakes it), never run here on the job runner that serves
 * every mailbox. The caller holds the mailbox lock. Errors are thrown; the caller logs them (the job's outcome stands).
 */
export async function syncOwnWrites(deps: OwnWritesDeps, mailboxId: string, paths: readonly string[], created: readonly string[] = []): Promise<OwnWritesResult> {
  const started = Date.now();
  const result: OwnWritesResult = { discovered: false, initial: 0, incremental: 0, deferred: 0, resets: 0, unknown: 0 };
  if (!paths.length) return result;
  const unique = [...new Set(paths)];
  let known = await liveFolders(deps.db, mailboxId, unique);
  if (known.length < unique.length) {
    await syncFolders(deps, mailboxId);
    result.discovered = true;
    known = await liveFolders(deps.db, mailboxId, unique);
  }
  result.unknown = unique.length - known.length;
  const ours = new Set(created);
  const fresh = known.filter((f) => f.initial_synced_at === null && ours.has(f.path)).map((f) => f.id);
  result.deferred = known.filter((f) => f.initial_synced_at === null && !ours.has(f.path)).length;
  if (fresh.length) {
    const r = await syncEnvelopes(deps, mailboxId, { folderIds: fresh });
    result.initial = r.folders;
  }
  // Complete targets, including the created ones whose initial pass just finished (it ends at the UIDNEXT it saw).
  const complete = (await liveFolders(deps.db, mailboxId, unique)).filter((f) => f.initial_synced_at !== null).map((f) => f.id);
  if (complete.length) {
    const r = await syncMailboxIncremental(deps, mailboxId, { changesIn: complete });
    result.incremental = complete.length;
    result.resets = r.resets;
  }
  deps.log({ msg: "own writes synced", mailboxId, ...result, ms: Date.now() - started });
  return result;
}

/** Logged, never thrown: a job that succeeded stays done when the follow-up sync fails (the next cycle catches up). */
export async function syncOwnWritesSafely(deps: OwnWritesDeps, mailboxId: string, paths: readonly string[], created: readonly string[] = []): Promise<OwnWritesResult | null> {
  try {
    return await syncOwnWrites(deps, mailboxId, paths, created);
  } catch (error) {
    deps.log({ msg: "own writes sync failed", mailboxId, error: describeError(error) });
    return null;
  }
}
