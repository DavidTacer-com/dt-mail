import type { Database, FolderSpecialUse, Kysely } from "@dt-mail/db";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { ENVELOPE_QUERY, envelopeRow } from "./parse.js";
import { threadMessages } from "../threads/assign.js";
import { beginFolderPass, finishFolderPass, storeEnvelopeBatch } from "./store.js";

export const DEFAULT_BATCH_SIZE = 500;
/** Matches no folder (an empty `in ()` list is not valid SQL). */
export const NO_FOLDER = "00000000-0000-0000-0000-000000000000";
/** 16 parameters per message row; PostgreSQL allows 65 535 per statement. */
export const MAX_BATCH_SIZE = 1000;

export interface BatchInfo {
  folderId: string;
  /** Number of the batch in this run (1-based, over all folders). */
  batch: number;
  locations: number;
  floor: number;
}

export interface EnvelopeSyncDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface EnvelopeSyncOptions {
  batchSize?: number;
  /** Called after each committed batch (progress; tests use it to stop a run mid-way). */
  onBatch?: (info: BatchInfo) => void | Promise<void>;
  /** Only these folders (of the mailbox, still incomplete); default all (TASK-012c: a folder our own APPEND created). */
  folderIds?: readonly string[];
}

export interface EnvelopeSyncResult {
  folders: number;
  batches: number;
  messages: number;
  locations: number;
  resets: number;
  /** Messages that could not be stored even one by one (logged as a count, retried on the next full rebuild). */
  skipped: number;
  /** Folders whose pass failed in this run; the others still ran. */
  failedFolders: number;
  /** Threading runs that failed (retried at the end of this run and by the next one). */
  threadingFailures: number;
}

/** The mailbox owner's addresses, left out of the subject fallback (every message shares them). */
function selfAddresses(account: MailboxAccount): string[] {
  return account.username.includes("@") ? [account.username.toLowerCase()] : [];
}

async function threadSafely(db: Kysely<Database>, account: MailboxAccount, result: EnvelopeSyncResult, touched: readonly string[]): Promise<void> {
  try {
    await threadMessages(db, account, { touched, selfAddresses: selfAddresses(account) });
  } catch {
    result.threadingFailures++;
  }
}

/** Wraps an error thrown by the caller's `onBatch`, so the folder loop does not mistake it for a folder error. */
class CallerAbort extends Error {
  constructor(readonly inner: unknown) {
    super("aborted by onBatch");
  }
}

/** PostgreSQL data errors (class 22: invalid text, out of range; 54: index row too big) of one bad message. */
function isDataError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(22|54)/.test(code);
}

// Inbox first, so the mailbox is usable after its first batch (architecture §4.2); Junk and Trash last.
const ORDER: Partial<Record<FolderSpecialUse, number>> = { inbox: 0, sent: 1, drafts: 2, archive: 3, flagged: 4, all: 6, junk: 7, trash: 8 };
const rank = (role: FolderSpecialUse | null) => (role ? (ORDER[role] ?? 5) : 5);

/**
 * Initial sync of envelopes and flags (TASK-009): for every selectable folder of the mailbox, newest to oldest, in
 * batches; each batch commits with the folder's progress, so a crash or restart resumes at the next batch and never
 * stores a message twice. Folders whose initial pass is complete are skipped (new mail is TASK-012). Read-only on
 * the server (EXAMINE). Logs counts and ids only.
 */
export async function syncEnvelopes(
  deps: EnvelopeSyncDeps,
  mailboxId: string,
  options: EnvelopeSyncOptions = {},
): Promise<EnvelopeSyncResult> {
  const started = Date.now();
  const batchSize = Math.min(Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1), MAX_BATCH_SIZE);
  const result: EnvelopeSyncResult = { folders: 0, batches: 0, messages: 0, locations: 0, resets: 0, skipped: 0, failedFolders: 0, threadingFailures: 0 };
  try {
    const account = await deps.directory.get(mailboxId);
    const folders = (
      await deps.db
        .selectFrom("folders")
        .select(["id", "path", "special_use"])
        .where("tenant_id", "=", account.tenantId)
        .where("mailbox_id", "=", account.mailboxId)
        .where("selectable", "=", true)
        .where("missing_since", "is", null)
        .where("initial_synced_at", "is", null)
        .where("server_create", "is", null) // not on the server yet (ADR-044)
        .$if(options.folderIds !== undefined, (q) => q.where("id", "in", options.folderIds!.length ? [...options.folderIds!] : [NO_FOLDER]))
        .execute()
    ).sort((a, b) => rank(a.special_use) - rank(b.special_use) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const client = await (deps.connect ?? connectMailbox)(account);
    try {
      for (const folder of folders) {
        try {
          await syncFolder(deps.db, client, account, folder, batchSize, result, options.onBatch);
          result.folders++;
        } catch (error) {
          // One folder's failure (deleted on the server since discovery, UIDVALIDITY moved mid-pass, ...) must not stop
          // the others. A dead connection or the caller's abort ends the run.
          if (error instanceof CallerAbort) throw error.inner;
          if (!client.usable) throw error;
          result.failedFolders++;
          deps.log({ msg: "folder envelope sync failed", mailboxId, folderId: folder.id, error: describeError(error) });
        }
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
    // Messages left unthreaded by an earlier failure or crash are picked up here, even when no batch ran.
    await threadSafely(deps.db, account, result, []);
    deps.log({ msg: "envelopes synced", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "envelope sync failed", mailboxId, error: describeError(error), ...result, ms: Date.now() - started });
    throw error;
  }
}

async function syncFolder(
  db: Kysely<Database>,
  client: ImapFlow,
  mailbox: MailboxAccount,
  folder: { id: string; path: string },
  batchSize: number,
  result: EnvelopeSyncResult,
  onBatch: EnvelopeSyncOptions["onBatch"],
): Promise<void> {
  const lock = await client.getMailboxLock(folder.path, { readOnly: true });
  try {
    const box = client.mailbox;
    if (!box) throw new Error("no mailbox selected");
    // UIDVALIDITY and UIDNEXT are required in the SELECT answer (RFC 9051 §7.1); without them nothing is safe to store.
    if (typeof box.uidValidity !== "bigint" || !(Number(box.uidNext) >= 1)) throw new Error("SELECT without UIDVALIDITY/UIDNEXT");
    const snap = {
      uidvalidity: box.uidValidity.toString(),
      uidnext: String(box.uidNext),
      highestmodseq: box.highestModseq === undefined ? null : box.highestModseq.toString(),
    };
    const pass = await beginFolderPass(db, mailbox, folder.id, snap);
    if (pass.reset) result.resets++;
    if (pass.done) return;

    let floor = pass.floor;
    if (floor > 1 && box.exists !== 0) {
      // strict: imapflow otherwise drops unparsable entries and truncates huge answers with only a warning, and the
      // folder would be marked complete with messages missing (review round 1).
      const found = await client.search({ uid: `1:${floor - 1}` }, { uid: true, strict: true });
      if (!found) throw new Error("UID SEARCH failed");
      // Only UIDs below the floor: a server may answer `1:n` with the highest UID when n is above it.
      const uids = found.filter((u) => u < floor).sort((a, b) => b - a);
      for (let i = 0; i < uids.length; i += batchSize) {
        const chunk = uids.slice(i, i + batchSize);
        const low = chunk[chunk.length - 1]!;
        const byUid = new Map<number, FetchMessageObject>();
        for await (const msg of client.fetch(`${low}:${chunk[0]}`, ENVELOPE_QUERY, { uid: true })) {
          // Unsolicited FETCH responses (another client changed flags meanwhile) arrive here too, without an envelope.
          if (msg.envelope && msg.uid >= low && msg.uid < floor) byUid.set(msg.uid, msg);
        }
        // A message expunged between SEARCH and FETCH is simply absent; the floor still moves past it.
        const rows = [...byUid.values()].map(envelopeRow);
        const target = { id: folder.id, uidvalidity: snap.uidvalidity };
        let stored;
        try {
          stored = await storeEnvelopeBatch(db, mailbox, target, rows, low);
        } catch (error) {
          if (!isDataError(error)) throw error;
          // One message the database refuses must not block the folder forever: store one by one, skip the bad ones.
          stored = { messages: 0, locations: 0, messageIds: [] as string[] };
          for (const row of rows) {
            try {
              const one = await storeEnvelopeBatch(db, mailbox, target, [row], floor);
              stored.messages += one.messages;
              stored.locations += one.locations;
              stored.messageIds.push(...one.messageIds);
            } catch (rowError) {
              if (!isDataError(rowError)) throw rowError;
              result.skipped++;
            }
          }
          await storeEnvelopeBatch(db, mailbox, target, [], low);
        }
        // Thread the new messages and refresh the threads whose messages changed flags, after the batch committed,
        // so the inbox list is complete after its first batch. A threading failure never fails the folder: threads are
        // derived data, and the run threads whatever is left at its end.
        await threadSafely(db, mailbox, result, stored.messageIds);
        floor = low;
        result.batches++;
        result.messages += stored.messages;
        result.locations += stored.locations;
        try {
          await onBatch?.({ folderId: folder.id, batch: result.batches, locations: stored.locations, floor });
        } catch (error) {
          throw new CallerAbort(error);
        }
      }
    }
    await finishFolderPass(db, { id: folder.id, uidvalidity: snap.uidvalidity });
  } finally {
    lock.release();
  }
}
