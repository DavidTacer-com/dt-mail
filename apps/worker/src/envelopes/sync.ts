import type { Database, FolderSpecialUse, Kysely } from "@dt-mail/db";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { ENVELOPE_QUERY, envelopeRow } from "./parse.js";
import { beginFolderPass, finishFolderPass, storeEnvelopeBatch } from "./store.js";

export const DEFAULT_BATCH_SIZE = 500;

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
}

export interface EnvelopeSyncResult {
  folders: number;
  batches: number;
  messages: number;
  locations: number;
  resets: number;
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
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const result: EnvelopeSyncResult = { folders: 0, batches: 0, messages: 0, locations: 0, resets: 0 };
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
        .execute()
    ).sort((a, b) => rank(a.special_use) - rank(b.special_use) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const client = await (deps.connect ?? connectMailbox)(account);
    try {
      for (const folder of folders) {
        await syncFolder(deps.db, client, account, folder, batchSize, result, options.onBatch);
        result.folders++;
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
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
    const snap = {
      uidvalidity: box.uidValidity.toString(),
      uidnext: String(box.uidNext),
      highestmodseq: box.highestModseq === undefined ? null : box.highestModseq.toString(),
    };
    const pass = await beginFolderPass(db, mailbox, folder.id, snap);
    if (pass.reset) result.resets++;
    if (pass.done) return;

    let floor = pass.floor;
    if (floor > 1 && box.exists > 0) {
      const found = await client.search({ uid: `1:${floor - 1}` }, { uid: true });
      if (!found) throw new Error("UID SEARCH failed");
      // Only UIDs below the floor: a server may answer `1:n` with the highest UID when n is above it.
      const uids = found.filter((u) => u < floor).sort((a, b) => b - a);
      for (let i = 0; i < uids.length; i += batchSize) {
        const chunk = uids.slice(i, i + batchSize);
        const low = chunk[chunk.length - 1]!;
        const fetched: FetchMessageObject[] = [];
        for await (const msg of client.fetch(`${low}:${chunk[0]}`, ENVELOPE_QUERY, { uid: true })) {
          if (msg.uid >= low && msg.uid < floor) fetched.push(msg);
        }
        // A message expunged between SEARCH and FETCH is simply absent; the floor still moves past it.
        const stored = await storeEnvelopeBatch(db, mailbox, { id: folder.id, uidvalidity: snap.uidvalidity }, fetched.map(envelopeRow), low);
        floor = low;
        result.batches++;
        result.messages += stored.messages;
        result.locations += stored.locations;
        await onBatch?.({ folderId: folder.id, batch: result.batches, locations: stored.locations, floor });
      }
    }
    await finishFolderPass(db, { id: folder.id, uidvalidity: snap.uidvalidity });
  } finally {
    lock.release();
  }
}
