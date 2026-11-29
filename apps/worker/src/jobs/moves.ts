import { enqueueMailJob, LOCAL_UID_BASE, lockThreads, recordMailChanges, refreshDerivedFlags, refreshThreads, restorePendingMoves, sql, threadsOf, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { deleteOrphanMessages } from "../envelopes/store.js";
import type { MailboxAccount } from "../mailbox/account.js";
import type { ClaimedJob } from "./queue.js";
import { createPendingFolders, type RoleFolderResult } from "./role-folders.js";
import { STORE_CHUNK, WRITEBACK_FLAGS } from "./writeback.js";

// IMAP write-back of the user's moves (TASK-013-2, ADR-033). The job carries no data: it moves every pending move of
// its mailbox (`pending_moves`) with `UID MOVE`, or without MOVE with `UID COPY` + `\Deleted` + `UID EXPUNGE` (UIDPLUS
// required: a plain EXPUNGE would remove other messages marked \Deleted). The placeholder location then takes the UID
// from COPYUID. Runs under the mailbox's lock (sync runner).

export const WRITEBACK_MOVES = "writeback.moves";

/** Neither MOVE nor UIDPLUS: a move cannot be done without risking other messages. Permanent. */
export class MoveUnsupportedError extends Error {
  override name = "MoveUnsupportedError";
}

export interface MoveWritebackResult {
  moved: number;
  restored: number;
  /** Role folders this run created on the server first (ADR-044). */
  folders?: RoleFolderResult;
}

interface Row {
  id: string;
  message_id: string;
  from_folder_id: string;
  from_uid: string;
  from_uidvalidity: string;
  to_folder_id: string;
  local_uid: string;
  copied_uid: string | null;
  from_path: string;
  from_now: string | null;
  from_ok: boolean;
  to_path: string;
  to_now: string | null;
  to_ok: boolean;
  /** The target is a role folder still to be created on the server (ADR-044). */
  to_pending: boolean;
  /** Message-ID (without brackets), to find a message again in its target on a retry. */
  hdr: string | null;
}

async function load(db: Kysely<Database>, account: MailboxAccount): Promise<Row[]> {
  return db
    .selectFrom("pending_moves as p")
    .innerJoin("folders as f", "f.id", "p.from_folder_id")
    .innerJoin("folders as t", "t.id", "p.to_folder_id")
    .innerJoin("messages as m", "m.id", "p.message_id")
    .select([
      "m.message_id_hdr as hdr",
      "p.id",
      "p.message_id",
      "p.from_folder_id",
      "p.from_uid",
      "p.from_uidvalidity",
      "p.to_folder_id",
      "p.local_uid",
      "p.copied_uid",
      "f.path as from_path",
      "f.uidvalidity as from_now",
      sql<boolean>`(f.selectable and f.missing_since is null)`.as("from_ok"),
      "t.path as to_path",
      "t.uidvalidity as to_now",
      // A role folder not on the server (yet): createPendingFolders runs first; still pending or refused = unwritable.
      sql<boolean>`(t.selectable and t.missing_since is null and t.server_create is null)`.as("to_ok"),
      sql<boolean>`(t.server_create is not distinct from 'pending')`.as("to_pending"),
    ])
    .where("p.tenant_id", "=", account.tenantId)
    .where("p.mailbox_id", "=", account.mailboxId)
    .orderBy("p.seq")
    .execute();
}

export async function runMoveWriteback(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: ClaimedJob, log?: (e: Record<string, unknown>) => void): Promise<MoveWritebackResult> {
  const mailbox: MailboxRef = { tenantId: account.tenantId, mailboxId: account.mailboxId };
  const result: MoveWritebackResult = { moved: 0, restored: 0 };
  try {
    // Trash, Archive or Junk the api created locally (ADR-044): on the server before anything moves into them. A refusal
    // leaves the row `refused`, and the moves into it go back below (unwritable target).
    const folders = await createPendingFolders(db, client, mailbox, log);
    if (folders.created || folders.existing || folders.refused) result.folders = folders;
    // A target that became pending after createPendingFolders ran (an action during this run) waits for the next run,
    // which the "left" check below queues.
    const rows = (await load(db, account)).filter((r) => !(r.to_pending && r.copied_uid === null && r.from_folder_id !== r.to_folder_id));
    // Moved back to the source before the write-back: nothing to do on the server.
    const cancelled = rows.filter((r) => r.from_folder_id === r.to_folder_id && r.copied_uid === null);
    // A source or target that cannot be used (gone, not selectable, reset): the move goes back.
    const unwritable = rows.filter(
      (r) => !cancelled.includes(r) && (!r.from_ok || r.from_now !== r.from_uidvalidity || (r.copied_uid === null && (!r.to_ok || r.to_now === null))),
    );
    result.restored += await restore(db, mailbox, [...cancelled, ...unwritable]);
    let rest = rows.filter((r) => !cancelled.includes(r) && !unwritable.includes(r));
    // A retry: the last run may have moved or copied messages without learning their new UIDs (answer lost, connection
    // dropped, or a failure before the copy was recorded). Found in the target by Message-ID, they are not moved or
    // copied a second time (review round 1).
    if (job.attempts > 1) {
      await recover(db, client, mailbox, rest);
      rest = (await load(db, account)).filter((r) => rest.some((x) => x.id === r.id));
    }
    const bySource = new Map<string, Row[]>();
    for (const r of rest) bySource.set(r.from_folder_id, [...(bySource.get(r.from_folder_id) ?? []), r]);
    // One source folder that fails does not hold back the others; the job fails at the end and retries the rest.
    let failure: unknown = null;
    for (const group of bySource.values()) {
      try {
        result.moved += await moveFrom(db, client, mailbox, group, (list) => restore(db, mailbox, list).then((n) => void (result.restored += n)));
      } catch (error) {
        if (!client.usable || error instanceof MoveUnsupportedError) throw error;
        failure ??= error;
      }
    }
    if (failure) throw failure;
    // Moves that continue from a new place (moved on while the command ran) are left for another run.
    const left = await db.selectFrom("pending_moves").select("id").where("mailbox_id", "=", account.mailboxId).limit(1).executeTakeFirst();
    if (left) await enqueueMailJob(db, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_MOVES, payload: {}, dedupeKey: `moves:${account.mailboxId}` });
    return result;
  } finally {
    // Flag changes made on a placeholder waited for its real UID (the flag write-back skips placeholders): queued
    // whatever happened here, also when the moves failed or went back (review round 1).
    await queueFlagsLeft(db, mailbox);
  }
}

async function queueFlagsLeft(db: Kysely<Database>, mailbox: MailboxRef): Promise<void> {
  const left = await db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", mailbox.mailboxId).where("uid", "<", String(LOCAL_UID_BASE)).limit(1).executeTakeFirst();
  if (left) await enqueueMailJob(db, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${mailbox.mailboxId}` });
}

/** The moves of one source folder. */
async function moveFrom(db: Kysely<Database>, client: ImapFlow, mailbox: MailboxRef, group: Row[], back: (rows: Row[]) => Promise<void>): Promise<number> {
  const first = group[0]!;
  const canMove = client.capabilities.has("MOVE");
  const uidplus = client.capabilities.has("UIDPLUS");
  if (!canMove && !uidplus) throw new MoveUnsupportedError("server has neither MOVE nor UIDPLUS");
  let moved = 0;
  const lock = await client.getMailboxLock(first.from_path);
  try {
    if (client.mailbox === false || client.mailbox?.uidValidity?.toString() !== first.from_uidvalidity) {
      // Reset since the action: these UIDs mean other messages now.
      await back(group);
      return 0;
    }
    // A copy that is already done and recorded (the location is the copy): only the source removal is left, so a retry
    // never copies twice.
    const copied = group.filter((r) => r.copied_uid !== null);
    if (copied.length) {
      await expunge(client, copied.map((r) => Number(r.from_uid)));
      await db.deleteFrom("pending_moves").where("id", "in", copied.map((r) => r.id)).execute();
      moved += copied.length;
    }
    const byTarget = new Map<string, Row[]>();
    for (const r of group.filter((x) => x.copied_uid === null)) byTarget.set(r.to_folder_id, [...(byTarget.get(r.to_folder_id) ?? []), r]);
    for (const list of byTarget.values()) {
      for (let i = 0; i < list.length; i += STORE_CHUNK) {
        const chunk = list.slice(i, i + STORE_CHUNK);
        const uids = chunk.map((r) => Number(r.from_uid));
        const target = chunk[0]!.to_path;
        if (canMove) {
          const res = await client.messageMove(uids, target, { uid: true });
          if (!res) throw new Error("MOVE refused");
          await settle(db, mailbox, chunk, res.uidMap ?? null, res.uidValidity?.toString() ?? null);
        } else {
          const res = await client.messageCopy(uids, target, { uid: true });
          if (!res) throw new Error("COPY refused");
          // Recorded (the placeholder becomes the copy) before the source is touched: a failure from here on never
          // leads to a second COPY.
          await recordCopies(db, mailbox, chunk, res.uidMap ?? null, res.uidValidity?.toString() ?? null);
          await expunge(client, uids);
          await db.deleteFrom("pending_moves").where("id", "in", chunk.map((r) => r.id)).where("copied_uid", "is not", null).execute();
        }
        moved += chunk.length;
      }
    }
  } finally {
    lock.release();
  }
  return moved;
}

/** `\Deleted` + `UID EXPUNGE` of exactly these UIDs (UIDPLUS; never a plain EXPUNGE). */
async function expunge(client: ImapFlow, uids: number[]): Promise<void> {
  if (!client.capabilities.has("UIDPLUS")) throw new MoveUnsupportedError("UID EXPUNGE needs UIDPLUS");
  if (!(await client.messageDelete(uids, { uid: true }))) throw new Error("UID EXPUNGE refused");
}

/**
 * The messages of these rows exist in their target on the server under the given UIDs while the source is still to be
 * removed (COPY fallback, or found again by `recover`): the placeholder becomes the copy and the row keeps only the
 * source removal (`copied_uid`). A row the user moved on meanwhile (undo included) gets a new pending move from the copy
 * to where the user wants it now (review round 1: the copy's UID belongs to the first target only). No UID known: the
 * placeholder goes (the sync reads the copy as new mail) and the row is deleted.
 */
async function recordCopies(db: Kysely<Database>, mailbox: MailboxRef, rows: Row[], map: Map<number, number> | null, targetUidvalidity: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockThreads(trx, mailbox.mailboxId);
    const current = await currentRows(trx, rows);
    const dropped: string[] = [];
    for (const r of rows) {
      const cur = current.get(r.id);
      if (!cur) continue;
      const uid = map?.get(Number(r.from_uid));
      if (uid === undefined || targetUidvalidity === null || targetUidvalidity !== r.to_now) {
        await trx.deleteFrom("message_locations").where("folder_id", "=", cur.to_folder_id).where("uid", "=", cur.local_uid).execute();
        await trx.deleteFrom("pending_moves").where("id", "=", r.id).execute();
        dropped.push(r.message_id);
        continue;
      }
      if (cur.to_folder_id === r.to_folder_id) {
        if (await taken(trx, r.to_folder_id, uid)) {
          await trx.deleteFrom("message_locations").where("folder_id", "=", r.to_folder_id).where("uid", "=", cur.local_uid).execute();
          dropped.push(r.message_id);
        } else await trx.updateTable("message_locations").set({ uid: String(uid), updated_at: sql<Date>`now()` }).where("folder_id", "=", r.to_folder_id).where("uid", "=", cur.local_uid).execute();
      } else {
        // The placeholder (now in the folder the user wants) gets a fresh UID and its own pending move from the copy.
        const local = (await sql<{ v: string }>`select nextval('local_uid_seq')::text as v`.execute(trx)).rows[0]!.v;
        await trx.updateTable("message_locations").set({ uid: local, updated_at: sql<Date>`now()` }).where("folder_id", "=", cur.to_folder_id).where("uid", "=", cur.local_uid).execute();
        await trx
          .insertInto("pending_moves")
          .values({ tenant_id: mailbox.tenantId, mailbox_id: mailbox.mailboxId, message_id: r.message_id, from_folder_id: r.to_folder_id, from_uidvalidity: targetUidvalidity, from_uid: String(uid), to_folder_id: cur.to_folder_id, local_uid: local })
          .onConflict((oc) => oc.columns(["from_folder_id", "from_uid"]).doNothing())
          .execute();
      }
      await trx.updateTable("pending_moves").set({ copied_uid: String(uid), updated_at: sql<Date>`now()` }).where("id", "=", r.id).execute();
    }
    if (dropped.length) await afterLocationLoss(trx, mailbox, dropped);
  });
}

const taken = async (trx: Kysely<Database>, folderId: string, uid: number) =>
  !!(await trx.selectFrom("message_locations").select("uid").where("folder_id", "=", folderId).where("uid", "=", String(uid)).executeTakeFirst());

async function currentRows(trx: Kysely<Database>, rows: Row[]) {
  const now = await trx.selectFrom("pending_moves").select(["id", "to_folder_id", "local_uid"]).where("id", "in", rows.map((r) => r.id)).forUpdate().execute();
  return new Map(now.map((r) => [r.id, r]));
}

/**
 * On a retry: messages of these rows that are already in their target on the server (a MOVE or COPY of the last run
 * whose answer was lost) are recorded as copies by Message-ID — the newest target UID not stored locally yet — so this
 * run only removes the source (a no-op after a MOVE) instead of moving or copying them again.
 */
async function recover(db: Kysely<Database>, client: ImapFlow, mailbox: MailboxRef, rows: Row[]): Promise<void> {
  const byTarget = new Map<string, Row[]>();
  for (const r of rows.filter((x) => x.copied_uid === null && x.hdr)) byTarget.set(r.to_folder_id, [...(byTarget.get(r.to_folder_id) ?? []), r]);
  for (const list of byTarget.values()) {
    const found = new Map<number, number>();
    const lock = await client.getMailboxLock(list[0]!.to_path, { readOnly: true });
    try {
      if (client.mailbox === false || client.mailbox?.uidValidity?.toString() !== list[0]!.to_now) continue;
      for (const r of list) {
        const uids = await client.search({ header: { "message-id": r.hdr! } }, { uid: true });
        if (!uids || !uids.length) continue;
        const stored = new Set(
          (await db.selectFrom("message_locations").select("uid").where("folder_id", "=", r.to_folder_id).where("uid", "in", uids.map(String)).execute()).map((x) => Number(x.uid)),
        );
        const fresh = uids.filter((u) => !stored.has(u));
        if (fresh.length) found.set(Number(r.from_uid), Math.max(...fresh));
      }
    } finally {
      lock.release();
    }
    const hits = list.filter((r) => found.has(Number(r.from_uid)));
    if (hits.length) await recordCopies(db, mailbox, hits, found, list[0]!.to_now);
  }
}

/**
 * After the server moved the messages: each placeholder takes its new UID (COPYUID). A move the user changed meanwhile
 * (moved on to another folder) continues from where the message is on the server now. Without a COPYUID entry the
 * placeholder goes and the sync reads the message in the target as new mail.
 */
async function settle(db: Kysely<Database>, mailbox: MailboxRef, rows: Row[], map: Map<number, number> | null, targetUidvalidity: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockThreads(trx, mailbox.mailboxId);
    const current = await currentRows(trx, rows);
    const dropped: string[] = [];
    for (const r of rows) {
      const cur = current.get(r.id);
      if (!cur) continue; // restored meanwhile (folder purge): the sync reads both folders
      const uid = map?.get(Number(r.from_uid));
      const known = uid !== undefined && targetUidvalidity !== null && targetUidvalidity === r.to_now;
      if (known && cur.to_folder_id === r.to_folder_id) {
        if (await taken(trx, r.to_folder_id, uid)) {
          await trx.deleteFrom("message_locations").where("folder_id", "=", r.to_folder_id).where("uid", "=", cur.local_uid).execute();
          dropped.push(r.message_id);
        } else await trx.updateTable("message_locations").set({ uid: String(uid), updated_at: sql<Date>`now()` }).where("folder_id", "=", r.to_folder_id).where("uid", "=", cur.local_uid).execute();
        await trx.deleteFrom("pending_moves").where("id", "=", r.id).execute();
      } else if (known) {
        // Moved on (or back) while the command ran: the next run moves it from its new place on the server.
        await trx
          .updateTable("pending_moves")
          .set({ from_folder_id: r.to_folder_id, from_uid: String(uid), from_uidvalidity: targetUidvalidity!, copied_uid: null, updated_at: sql<Date>`now()` })
          .where("id", "=", r.id)
          .execute();
      } else {
        await trx.deleteFrom("message_locations").where("folder_id", "=", cur.to_folder_id).where("uid", "=", cur.local_uid).execute();
        await trx.deleteFrom("pending_moves").where("id", "=", r.id).execute();
        dropped.push(r.message_id);
      }
    }
    if (dropped.length) await afterLocationLoss(trx, mailbox, dropped);
  });
}

/** Messages that lost a location: orphans deleted, derived flags and threads refreshed, change records (last). */
async function afterLocationLoss(trx: Kysely<Database>, mailbox: MailboxRef, messageIds: string[]): Promise<void> {
  const threads = await threadsOf(trx, mailbox, messageIds);
  const deleted = new Set(await deleteOrphanMessages(trx, mailbox, messageIds));
  const kept = messageIds.filter((id) => !deleted.has(id));
  await refreshDerivedFlags(trx, kept);
  const refreshed = await refreshThreads(trx, mailbox, threads);
  await recordMailChanges(trx, mailbox, { messageUpserts: kept, messageDeletes: [...deleted], threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
}

/**
 * Puts moves back to their source (`restorePendingMoves`, which also requests a full diff of both folders). Rows the
 * user moved on since they were read are left for the next run.
 */
async function restore(db: Kysely<Database>, mailbox: MailboxRef, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  return db.transaction().execute(async (trx) => {
    const res = await restorePendingMoves(trx, mailbox, rows.map((r) => r.id), new Map(rows.map((r) => [r.id, r.to_folder_id])));
    await afterLocationLoss(trx, mailbox, res.messageIds);
    return res.restored + res.removed;
  });
}

/** After the last attempt failed: every pending move of the mailbox goes back to its source (ADR-033). */
export async function revertPendingMoves(db: Kysely<Database>, tenantId: string, mailboxId: string): Promise<number> {
  const rows = await load(db, { tenantId, mailboxId } as MailboxAccount);
  try {
    return await restore(db, { tenantId, mailboxId }, rows);
  } finally {
    await queueFlagsLeft(db, { tenantId, mailboxId });
  }
}
