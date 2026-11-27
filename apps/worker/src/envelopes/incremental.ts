import type { Database, Kysely } from "@dt-mail/db";
import type { ExpungeEvent, FetchMessageObject, ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount } from "../mailbox/account.js";
import { threadMessages } from "../threads/assign.js";
import { ENVELOPE_QUERY, envelopeRow, flagState } from "./parse.js";
import { advanceFolder, applyFlagChanges, beginFolderPass, removeLocations, storeEnvelopeBatch, type FlagRow } from "./store.js";
import { DEFAULT_BATCH_SIZE, type EnvelopeSyncDeps } from "./sync.js";

// Incremental sync (TASK-012, architecture §4.3): after a folder's initial pass, each pass brings the cache up to the
// server — new mail above the stored UIDNEXT, flag changes (CONDSTORE `CHANGEDSINCE`, else a full FLAGS diff) and
// expunges (QRESYNC `VANISHED`, else a strict UID SEARCH diff). UIDVALIDITY moved → the folder is reset and its initial
// pass runs again. Read-only on the server (EXAMINE). The folder's UIDNEXT / HIGHESTMODSEQ move forward only after
// every step of the pass committed, to the values the server reported when the pass opened the folder: a crash at any
// point repeats the pass, and repeating is harmless (upserts, distinct-only updates).

export interface IncrementalFolderResult {
  /** UIDVALIDITY moved: locations dropped, initial pass restarts (`syncEnvelopes`). */
  reset: boolean;
  /** New messages stored (rows created). */
  newMessages: number;
  /** Locations added (new mail in this folder, also of messages already known from another folder). */
  newLocations: number;
  /** Messages whose stored flags changed. */
  flagChanges: number;
  /** Locations removed (expunged on the server) and messages deleted with their last location. */
  expunged: number;
  deletedMessages: number;
  /** How changes were found. */
  mode: "qresync" | "condstore" | "full";
}

export interface IncrementalSyncResult {
  folders: number;
  failedFolders: number;
  resets: number;
  newMessages: number;
  flagChanges: number;
  expunged: number;
  threadingFailures: number;
  /** Folders per detection mode (QRESYNC / CONDSTORE / full diff). */
  modes: Record<IncrementalFolderResult["mode"], number>;
}

interface FolderState {
  id: string;
  path: string;
  uidvalidity: string;
  uidnext: string;
  highestmodseq: string | null;
}

/** Flags fetched per FETCH window in full mode (no CONDSTORE): keeps one answer and one update statement bounded. */
const FLAG_WINDOW = 5000;

function flagRow(msg: FetchMessageObject): FlagRow {
  return { uid: msg.uid, modseq: msg.modseq === undefined ? null : msg.modseq.toString(), ...flagState(msg.flags) };
}

/**
 * One incremental pass over one folder whose initial pass is complete. `client` must not have the folder open (the
 * QRESYNC parameters only apply when the folder is selected here).
 */
export async function syncFolderIncremental(
  db: Kysely<Database>,
  client: ImapFlow,
  mailbox: MailboxAccount,
  folder: FolderState,
  options: { batchSize?: number; touched?: (messageIds: string[]) => Promise<void> } = {},
): Promise<IncrementalFolderResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const qresync = client.enabled.has("QRESYNC") && client.capabilities.has("QRESYNC") && folder.highestmodseq !== null;
  const vanished = new Set<number>();
  const onExpunge = (e: ExpungeEvent) => {
    if (e.path === folder.path && e.vanished && e.uid !== undefined) vanished.add(e.uid);
  };
  client.on("expunge", onExpunge);
  const lock = await client.getMailboxLock(folder.path, {
    readOnly: true,
    ...(qresync ? { changedSince: folder.highestmodseq!, uidValidity: folder.uidvalidity } : {}),
  });
  try {
    const box = client.mailbox;
    if (!box) throw new Error("no mailbox selected");
    if (typeof box.uidValidity !== "bigint" || !(Number(box.uidNext) >= 1)) throw new Error("SELECT without UIDVALIDITY/UIDNEXT");
    const snap = {
      uidvalidity: box.uidValidity.toString(),
      uidnext: String(box.uidNext),
      highestmodseq: box.highestModseq === undefined ? null : box.highestModseq.toString(),
    };
    const result: IncrementalFolderResult = { reset: false, newMessages: 0, newLocations: 0, flagChanges: 0, expunged: 0, deletedMessages: 0, mode: "full" };
    if (snap.uidvalidity !== folder.uidvalidity) {
      // RFC 9051 §2.3.1.1: the old UIDs mean nothing now. Drop the folder's locations; the initial pass runs again.
      await beginFolderPass(db, mailbox, folder.id, snap);
      return { ...result, reset: true };
    }
    const target = { id: folder.id, uidvalidity: folder.uidvalidity };
    const condstore = client.capabilities.has("CONDSTORE") && folder.highestmodseq !== null && snap.highestmodseq !== null;
    result.mode = qresync ? "qresync" : condstore ? "condstore" : "full";
    const known = Number(folder.uidnext);
    const next = Number(snap.uidnext);

    // 1. New mail: UIDs from the stored UIDNEXT up to the one reported now (later arrivals are the next pass's).
    if (next > known && box.exists !== 0) {
      const found = await client.search({ uid: `${known}:${next - 1}` }, { uid: true, strict: true });
      if (!found) throw new Error("UID SEARCH failed");
      // `n:m` with n above the highest UID answers with the highest UID: keep only the range asked for.
      const uids = found.filter((u) => u >= known && u < next).sort((a, b) => a - b);
      for (let i = 0; i < uids.length; i += batchSize) {
        const chunk = uids.slice(i, i + batchSize);
        const rows = [];
        for await (const msg of client.fetch(`${chunk[0]}:${chunk[chunk.length - 1]}`, ENVELOPE_QUERY, { uid: true })) {
          if (msg.envelope && msg.uid >= chunk[0]! && msg.uid <= chunk[chunk.length - 1]!) rows.push(envelopeRow(msg));
        }
        // The floor argument only ever lowers initial_sync_floor; a UID above it leaves it as it is.
        const stored = await storeEnvelopeBatch(db, mailbox, target, rows, chunk[0]!);
        result.newMessages += stored.messages;
        result.newLocations += stored.locations;
        await options.touched?.(stored.messageIds);
      }
    }

    // 2. Flag changes of the messages known before this pass.
    if (known > 1) {
      if (condstore) {
        if (snap.highestmodseq !== folder.highestmodseq) {
          const rows: FlagRow[] = [];
          for await (const msg of client.fetch(`1:${known - 1}`, { uid: true, flags: true }, { uid: true, changedSince: BigInt(folder.highestmodseq!) })) {
            if (msg.uid < known && msg.flags) rows.push(flagRow(msg));
          }
          const changed = await applyFlagChanges(db, mailbox, target, rows);
          result.flagChanges += changed.length;
        }
      } else {
        for (let low = 1; low < known; low += FLAG_WINDOW) {
          const high = Math.min(low + FLAG_WINDOW - 1, known - 1);
          const rows: FlagRow[] = [];
          for await (const msg of client.fetch(`${low}:${high}`, { uid: true, flags: true }, { uid: true })) {
            if (msg.uid >= low && msg.uid <= high && msg.flags) rows.push(flagRow(msg));
          }
          const changed = await applyFlagChanges(db, mailbox, target, rows);
          result.flagChanges += changed.length;
        }
      }

      // 3. Expunges among the messages known before this pass.
      let gone: number[];
      if (qresync) {
        gone = [...vanished].filter((u) => u < known);
      } else {
        // strict: a truncated or garbled answer must fail, never look like mass deletion (review rule of TASK-009).
        const present = await client.search({ uid: `1:${known - 1}` }, { uid: true, strict: true });
        if (!present) throw new Error("UID SEARCH failed");
        const onServer = new Set(present);
        const stored = await db.selectFrom("message_locations").select("uid").where("folder_id", "=", folder.id).where("uid", "<", String(known)).execute();
        gone = stored.map((r) => Number(r.uid)).filter((u) => !onServer.has(u));
      }
      const removed = await removeLocations(db, mailbox, target, gone);
      result.expunged += removed.locations;
      result.deletedMessages += removed.messages;
    }

    await advanceFolder(db, target, snap);
    return result;
  } finally {
    lock.release();
    client.off("expunge", onExpunge);
  }
}

/**
 * Incremental pass over every folder of the mailbox whose initial pass is complete (Inbox first). One failing folder
 * does not stop the others; a dead connection ends the run. Threads follow each committed step.
 */
export async function syncMailboxIncremental(deps: EnvelopeSyncDeps, mailboxId: string, options: { batchSize?: number } = {}): Promise<IncrementalSyncResult> {
  const started = Date.now();
  const result: IncrementalSyncResult = {
    folders: 0,
    failedFolders: 0,
    resets: 0,
    newMessages: 0,
    flagChanges: 0,
    expunged: 0,
    threadingFailures: 0,
    modes: { qresync: 0, condstore: 0, full: 0 },
  };
  const account = await deps.directory.get(mailboxId);
  const self = account.username.includes("@") ? [account.username.toLowerCase()] : [];
  const thread = async (touched: string[]) => {
    try {
      await threadMessages(deps.db, account, { touched, selfAddresses: self });
    } catch {
      result.threadingFailures++;
    }
  };
  const folders = await deps.db
    .selectFrom("folders")
    .select(["id", "path", "uidvalidity", "uidnext", "highestmodseq", "special_use"])
    .where("tenant_id", "=", account.tenantId)
    .where("mailbox_id", "=", account.mailboxId)
    .where("selectable", "=", true)
    .where("missing_since", "is", null)
    .where("initial_synced_at", "is not", null)
    .execute();
  folders.sort((a, b) => Number(b.special_use === "inbox") - Number(a.special_use === "inbox") || (a.path < b.path ? -1 : 1));
  const client = await (deps.connect ?? connectMailbox)(account);
  try {
    for (const f of folders) {
      if (f.uidvalidity === null || f.uidnext === null) continue;
      try {
        const r = await syncFolderIncremental(deps.db, client, account, { id: f.id, path: f.path, uidvalidity: f.uidvalidity, uidnext: f.uidnext, highestmodseq: f.highestmodseq }, { ...options, touched: thread });
        result.folders++;
        if (r.reset) result.resets++;
        result.newMessages += r.newMessages;
        result.flagChanges += r.flagChanges;
        result.expunged += r.expunged;
        if (!r.reset) result.modes[r.mode]++;
      } catch (error) {
        if (!client.usable) throw error;
        result.failedFolders++;
        deps.log({ msg: "folder incremental sync failed", mailboxId, folderId: f.id, error: describeError(error) });
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  // Flag changes and expunges changed messages that threads aggregate: refresh is done inside each step; this picks up
  // messages a failed threading run left unthreaded.
  await thread([]);
  deps.log({ msg: "incremental sync", mailboxId, ...result, ms: Date.now() - started });
  return result;
}
