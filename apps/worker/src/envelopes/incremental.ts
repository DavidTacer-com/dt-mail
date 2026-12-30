import { applyRuleQueue, queueRuleDecisions, sql, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";
import type { ExpungeEvent, FetchMessageObject, ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount } from "../mailbox/account.js";
import { queueNewMailPush } from "../push/queue.js";
import { queueAutoReplies } from "../auto-reply/queue.js";
import { threadMessages } from "../threads/assign.js";
import { ENVELOPE_QUERY, envelopeRow, flagState } from "./parse.js";
import { advanceFolder, applyFlagChanges, beginFolderPass, removeLocations, storeEnvelopeBatch, type FlagRow } from "./store.js";
import { DEFAULT_BATCH_SIZE, type EnvelopeSyncDeps } from "./sync.js";

// Incremental sync (TASK-012, architecture §4.3): after a folder's initial pass, each mailbox pass brings the cache up to
// the server in two phases over all complete folders:
//   A. per folder: UIDVALIDITY check (moved → reset, initial pass again) and new mail above the stored UIDNEXT;
//   B. per folder: flag changes (CONDSTORE `CHANGEDSINCE`, else a full FLAGS diff) and expunges (QRESYNC `VANISHED`,
//      else a strict UID SEARCH diff), then UIDNEXT / HIGHESTMODSEQ move forward.
// New mail of every folder is stored before any expunge, so a message moved from INBOX to Archive gets its new location
// before the old one goes and keeps its row (body, draft links, client state; review round 1). Folder state moves only
// after both phases committed, to the values of phase A's SELECT: a crash anywhere repeats the pass, and repeating is
// harmless (upserts, distinct-only updates). Read-only on the server (EXAMINE).

export interface IncrementalFolderResult {
  /** UIDVALIDITY moved: locations dropped, initial pass restarts (`syncEnvelopes`). */
  reset: boolean;
  /** New messages stored (rows created). */
  newMessages: number;
  /** Locations added (new mail in this folder, also of messages already known from another folder). */
  newLocations: number;
  /** New Inbox messages a rule or the block list moved / flagged (TASK-060). */
  ruleMoves: number;
  ruleFlags: number;
  /** Messages whose stored flags changed. */
  flagChanges: number;
  /** Locations removed (expunged on the server) and messages deleted with their last location. */
  expunged: number;
  deletedMessages: number;
  /** How changes were found: QRESYNC (the SELECT really carried it), CONDSTORE, or a full diff. */
  mode: "qresync" | "condstore" | "full";
}

export interface IncrementalSyncResult {
  folders: number;
  failedFolders: number;
  resets: number;
  newMessages: number;
  /** New Inbox messages a rule or the block list moved / flagged (TASK-060). */
  ruleMoves: number;
  ruleFlags: number;
  flagChanges: number;
  expunged: number;
  threadingFailures: number;
  /** Folders per detection mode (QRESYNC / CONDSTORE / full diff). */
  modes: Record<IncrementalFolderResult["mode"], number>;
}

export interface FolderState {
  id: string;
  path: string;
  uidvalidity: string;
  uidnext: string;
  highestmodseq: string | null;
  /** `folders.full_diff_requested_at` as text (exact) when this pass read it: a full diff is due (TASK-013-1). */
  fullDiffRequested?: string | null;
  /** `folders.special_use`: new mail in the Inbox is queued for push notifications (TASK-022-2). */
  specialUse?: string | null;
}

const without = (ids: string[], drop: string[]) => (drop.length ? ids.filter((id) => !drop.includes(id)) : ids);

/** Applies a mailbox's queued rule decisions until none are left (TASK-060). */
export async function applyQueuedRules(db: Kysely<Database>, mailbox: MailboxRef, result?: { ruleMoves: number; ruleFlags: number }): Promise<{ moved: number; flagged: number; skipped: number }> {
  const total = { moved: 0, flagged: 0, skipped: 0 };
  for (;;) {
    const r = await applyRuleQueue(db, mailbox);
    total.moved += r.moved;
    total.flagged += r.flagged;
    total.skipped += r.skipped;
    if (r.taken === 0) break;
  }
  if (result) {
    result.ruleMoves += total.moved;
    result.ruleFlags += total.flagged;
  }
  return total;
}

/** What phase A saw: the SELECT's state, which phase B stores when it has finished. */
export interface FolderSnapshot {
  uidvalidity: string;
  uidnext: string;
  highestmodseq: string | null;
}

/** Flags fetched per FETCH window in full mode (no CONDSTORE): keeps one answer and one update statement bounded. */
const FLAG_WINDOW = 5000;

function flagRow(msg: FetchMessageObject): FlagRow {
  return { uid: msg.uid, modseq: msg.modseq === undefined ? null : msg.modseq.toString(), ...flagState(msg.flags) };
}

function snapshotOf(client: ImapFlow): FolderSnapshot {
  const box = client.mailbox;
  if (!box) throw new Error("no mailbox selected");
  if (typeof box.uidValidity !== "bigint" || !(Number(box.uidNext) >= 1)) throw new Error("SELECT without UIDVALIDITY/UIDNEXT");
  return { uidvalidity: box.uidValidity.toString(), uidnext: String(box.uidNext), highestmodseq: box.highestModseq === undefined || box.noModseq ? null : box.highestModseq.toString() };
}

/**
 * Phase A for one folder: UIDVALIDITY check and new mail. Returns null when the folder was reset (UIDVALIDITY moved),
 * else the snapshot for phase B.
 */
export async function storeNewMail(
  db: Kysely<Database>,
  client: ImapFlow,
  mailbox: MailboxAccount,
  folder: FolderState,
  result: IncrementalFolderResult,
  options: { batchSize?: number; touched?: (messageIds: string[]) => Promise<void> } = {},
): Promise<FolderSnapshot | null> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const lock = await client.getMailboxLock(folder.path, { readOnly: true });
  try {
    const snap = snapshotOf(client);
    if (snap.uidvalidity !== folder.uidvalidity) {
      // RFC 9051 §2.3.1.1: the old UIDs mean nothing now. Drop the folder's locations; the initial pass runs again.
      await beginFolderPass(db, mailbox, folder.id, snap);
      result.reset = true;
      return null;
    }
    const known = Number(folder.uidnext);
    const next = Number(snap.uidnext);
    if (next > known && client.mailbox && client.mailbox.exists !== 0) {
      const found = await client.search({ uid: `${known}:${next - 1}` }, { uid: true, strict: true });
      if (!found) throw new Error("UID SEARCH failed");
      // `n:m` with n above the highest UID answers with the highest UID: keep only the range asked for.
      const uids = found.filter((u) => u >= known && u < next).sort((a, b) => a - b);
      const target = { id: folder.id, uidvalidity: folder.uidvalidity };
      for (let i = 0; i < uids.length; i += batchSize) {
        const chunk = uids.slice(i, i + batchSize);
        const rows = [];
        for await (const msg of client.fetch(`${chunk[0]}:${chunk[chunk.length - 1]}`, ENVELOPE_QUERY, { uid: true })) {
          if (msg.envelope && msg.uid >= chunk[0]! && msg.uid <= chunk[chunk.length - 1]!) rows.push(envelopeRow(msg));
        }
        // The floor argument only ever lowers initial_sync_floor; a UID above it leaves it as it is.
        // Only here (new UIDs of an already synced folder), never in the initial pass or after a UIDVALIDITY reset: new
        // Inbox mail is queued for a push notification (TASK-022-2, ADR-058).
        // TASK-060 (ADR-079): rules and the block list decide in the same transaction, first; mail they take out of the
        // Inbox or mark read is not notified.
        const inbox = folder.specialUse === "inbox";
        // TASK-083 (ADR-091): an automatic reply is queued in the same transaction, unless a rule sends the mail away.
        const created = async (trx: Kysely<Database>, ids: string[], suppressed: ReadonlySet<string>) => {
          const decided = await queueRuleDecisions(trx, mailbox, ids);
          await queueNewMailPush(trx, mailbox, folder.id, without(ids, decided.quiet));
          await queueAutoReplies(trx, mailbox, ids, suppressed, decided.away);
        };
        const stored = await storeEnvelopeBatch(db, mailbox, target, rows, chunk[0]!, inbox ? { created } : {});
        result.newMessages += stored.messages;
        result.newLocations += stored.locations;
        await options.touched?.(stored.messageIds);
        // Applied right after threading, so the mail leaves the Inbox moments after it arrived (the cycle's rules step
        // picks up whatever a crash left queued).
        // A failure here does not fail the folder: the rows stay queued for that step, which logs it.
        if (inbox && stored.messages > 0) await applyQueuedRules(db, mailbox, result).catch(() => undefined);
      }
    }
    return snap;
  } finally {
    lock.release();
  }
}

/**
 * Phase B for one folder: flag changes and expunges of every message stored before phase A's SELECT, then the folder
 * state moves to `snap`. Run it only after phase A of every folder of the pass.
 */
export async function applyServerChanges(
  db: Kysely<Database>,
  client: ImapFlow,
  mailbox: MailboxAccount,
  folder: FolderState,
  snap: FolderSnapshot,
  result: IncrementalFolderResult,
): Promise<void> {
  const target = { id: folder.id, uidvalidity: folder.uidvalidity };
  // A HIGHESTMODSEQ below the stored one (index rebuild, server move with the same UIDVALIDITY) makes CHANGEDSINCE and
  // QRESYNC report nothing: this pass does a full diff and stores the server's value (review round 1).
  const regressed = folder.highestmodseq !== null && snap.highestmodseq !== null && BigInt(snap.highestmodseq) < BigInt(folder.highestmodseq);
  // A reverted write-back asked for a full diff: the cache was set back to values the server may never have had.
  const forced = (folder.fullDiffRequested ?? null) !== null;
  const since = regressed || forced ? null : folder.highestmodseq;
  const advance = { exactModseq: regressed, clearFullDiff: folder.fullDiffRequested ?? null };
  const wantQresync = since !== null && client.enabled.has("QRESYNC") && client.capabilities.has("QRESYNC");
  const vanished = new Set<number>();
  const onExpunge = (e: ExpungeEvent) => {
    if (e.path === folder.path && e.vanished && e.uid !== undefined) vanished.add(e.uid);
  };
  client.on("expunge", onExpunge);
  const lock = await client.getMailboxLock(folder.path, { readOnly: true, ...(wantQresync ? { changedSince: since, uidValidity: folder.uidvalidity } : {}) });
  try {
    const now = snapshotOf(client);
    if (now.uidvalidity !== folder.uidvalidity) {
      await beginFolderPass(db, mailbox, folder.id, now);
      result.reset = true;
      return;
    }
    // imapflow sets `qresync` only when this SELECT carried the QRESYNC parameters and the server accepted them (not on
    // a reused open mailbox, not with NOMODSEQ or another UIDVALIDITY); otherwise the VANISHED list is not complete.
    const opened = client.mailbox as unknown as { qresync?: boolean } | false | undefined;
    const qresync = wantQresync && opened !== false && opened?.qresync === true;
    const condstore = since !== null && now.highestmodseq !== null && client.capabilities.has("CONDSTORE");
    result.mode = qresync ? "qresync" : condstore ? "condstore" : "full";
    // Everything stored before phase A's SELECT, incl. phase A's new mail and mail stored by a crashed earlier pass.
    const upper = Number(snap.uidnext);
    if (upper <= 1) return void (await advanceFolder(db, target, snap, advance));

    if (condstore) {
      if (now.highestmodseq !== since) {
        const rows: FlagRow[] = [];
        for await (const msg of client.fetch(`1:${upper - 1}`, { uid: true, flags: true }, { uid: true, changedSince: BigInt(since) })) {
          if (msg.uid < upper && msg.flags) rows.push(flagRow(msg));
        }
        result.flagChanges += (await applyFlagChanges(db, mailbox, target, rows)).length;
      }
    } else {
      for (let low = 1; low < upper; low += FLAG_WINDOW) {
        const high = Math.min(low + FLAG_WINDOW - 1, upper - 1);
        const rows: FlagRow[] = [];
        for await (const msg of client.fetch(`${low}:${high}`, { uid: true, flags: true }, { uid: true })) {
          if (msg.uid >= low && msg.uid <= high && msg.flags) rows.push(flagRow(msg));
        }
        result.flagChanges += (await applyFlagChanges(db, mailbox, target, rows)).length;
      }
    }

    let gone: number[];
    if (qresync) {
      // Every vanished UID: also those at or above the stored UIDNEXT, stored by a pass that crashed before it advanced
      // (review round 1, blocker). Removing an unknown UID is a no-op.
      gone = [...vanished];
    } else {
      // strict: a truncated or garbled answer must fail, never look like mass deletion (review rule of TASK-009).
      const present = await client.search({ uid: `1:${upper - 1}` }, { uid: true, strict: true });
      if (!present) throw new Error("UID SEARCH failed");
      const onServer = new Set(present);
      const stored = await db.selectFrom("message_locations").select("uid").where("folder_id", "=", folder.id).where("uid", "<", String(upper)).execute();
      gone = stored.map((r) => Number(r.uid)).filter((u) => !onServer.has(u));
    }
    const removed = await removeLocations(db, mailbox, target, gone);
    result.expunged += removed.locations;
    result.deletedMessages += removed.messages;
    await advanceFolder(db, target, snap, advance);
  } finally {
    lock.release();
    client.off("expunge", onExpunge);
  }
}

const emptyResult = (): IncrementalFolderResult => ({ reset: false, newMessages: 0, newLocations: 0, ruleMoves: 0, ruleFlags: 0, flagChanges: 0, expunged: 0, deletedMessages: 0, mode: "full" });

/**
 * Incremental pass over every folder of the mailbox whose initial pass is complete (Inbox first): phase A (new mail)
 * for all of them, then phase B (flags, expunges, advance). One failing folder does not stop the others (a folder that
 * failed phase A skips phase B); a dead connection ends the run. Threads follow each committed step.
 */
export async function syncMailboxIncremental(
  deps: EnvelopeSyncDeps,
  mailboxId: string,
  options: {
    batchSize?: number;
    /**
     * TASK-012c (right after our own write): phase B (flags, expunges, advance) only for these folders. Phase A (new mail)
     * still runs for every folder first, so a message another client moved out of one of them gets its new location
     * before the old one goes and keeps its row. The other folders do not advance: their next pass stores the same new
     * mail again (upserts, no change). Default: phase B for all.
     */
    changesIn?: readonly string[];
  } = {},
): Promise<IncrementalSyncResult> {
  const started = Date.now();
  const result: IncrementalSyncResult = {
    folders: 0,
    failedFolders: 0,
    resets: 0,
    newMessages: 0,
    ruleMoves: 0,
    ruleFlags: 0,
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
    .select(["id", "path", "uidvalidity", "uidnext", "highestmodseq", "special_use", sql<string | null>`full_diff_requested_at::text`.as("full_diff")])
    .where("tenant_id", "=", account.tenantId)
    .where("mailbox_id", "=", account.mailboxId)
    .where("selectable", "=", true)
    .where("missing_since", "is", null)
    .where("initial_synced_at", "is not", null)
    .where("server_create", "is", null) // not on the server yet (ADR-044)
    .execute();
  folders.sort((a, b) => Number(b.special_use === "inbox") - Number(a.special_use === "inbox") || (a.path < b.path ? -1 : 1));
  const client = await (deps.connect ?? connectMailbox)(account);
  const states: { folder: FolderState; snap: FolderSnapshot | null; r: IncrementalFolderResult; failed: boolean }[] = [];
  const fail = (folderId: string, error: unknown) => {
    if (!client.usable) throw error;
    result.failedFolders++;
    deps.log({ msg: "folder incremental sync failed", mailboxId, folderId, error: describeError(error) });
  };
  try {
    for (const f of folders) {
      if (f.uidvalidity === null || f.uidnext === null) continue;
      const folder: FolderState = { id: f.id, path: f.path, uidvalidity: f.uidvalidity, uidnext: f.uidnext, highestmodseq: f.highestmodseq, fullDiffRequested: f.full_diff, specialUse: f.special_use };
      const r = emptyResult();
      try {
        states.push({ folder, snap: await storeNewMail(deps.db, client, account, folder, r, { ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}), touched: thread }), r, failed: false });
      } catch (error) {
        fail(f.id, error);
        states.push({ folder, snap: null, r, failed: true });
      }
    }
    const changesIn = options.changesIn ? new Set(options.changesIn) : null;
    for (const s of states) {
      if (s.snap && (!changesIn || changesIn.has(s.folder.id))) {
        try {
          await applyServerChanges(deps.db, client, account, s.folder, s.snap, s.r);
        } catch (error) {
          fail(s.folder.id, error);
          s.failed = true;
        }
      }
      if (!s.failed) result.folders++;
      if (s.r.reset) result.resets++;
      else if (!s.failed) result.modes[s.r.mode]++;
      result.newMessages += s.r.newMessages;
      result.ruleMoves += s.r.ruleMoves;
      result.ruleFlags += s.r.ruleFlags;
      result.flagChanges += s.r.flagChanges;
      result.expunged += s.r.expunged;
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
