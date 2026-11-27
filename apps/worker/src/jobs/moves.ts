import { enqueueMailJob, lockThreads, recordMailChanges, refreshDerivedFlags, refreshThreads, restorePendingMoves, sql, threadsOf, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { deleteOrphanMessages } from "../envelopes/store.js";
import type { MailboxAccount } from "../mailbox/account.js";
import type { ClaimedJob } from "./queue.js";
import { STORE_CHUNK, WRITEBACK_FLAGS } from "./writeback.js";

// IMAP write-back of the user's moves (TASK-013-2, ADR-032). The job carries no data: it moves every pending move of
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
}

async function load(db: Kysely<Database>, account: MailboxAccount): Promise<Row[]> {
  return db
    .selectFrom("pending_moves as p")
    .innerJoin("folders as f", "f.id", "p.from_folder_id")
    .innerJoin("folders as t", "t.id", "p.to_folder_id")
    .select([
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
      sql<boolean>`(t.selectable and t.missing_since is null)`.as("to_ok"),
    ])
    .where("p.tenant_id", "=", account.tenantId)
    .where("p.mailbox_id", "=", account.mailboxId)
    .orderBy("p.seq")
    .execute();
}

export async function runMoveWriteback(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: ClaimedJob): Promise<MoveWritebackResult> {
  void job;
  const mailbox: MailboxRef = { tenantId: account.tenantId, mailboxId: account.mailboxId };
  const result: MoveWritebackResult = { moved: 0, restored: 0 };
  const rows = await load(db, account);
  // Moved back to the source before the write-back: nothing to do on the server.
  const cancelled = rows.filter((r) => r.from_folder_id === r.to_folder_id && r.copied_uid === null);
  // A source or target that cannot be used (gone, not selectable, reset): the move goes back, both folders re-read.
  const unwritable = rows.filter((r) => !cancelled.includes(r) && (!r.from_ok || !r.to_ok || r.from_now !== r.from_uidvalidity));
  if (cancelled.length) result.restored += await restore(db, mailbox, cancelled, false);
  if (unwritable.length) result.restored += await restore(db, mailbox, unwritable, true);
  const rest = rows.filter((r) => !cancelled.includes(r) && !unwritable.includes(r));
  const bySource = new Map<string, Row[]>();
  for (const r of rest) bySource.set(r.from_folder_id, [...(bySource.get(r.from_folder_id) ?? []), r]);
  // One source folder that fails does not hold back the others; the job fails at the end and retries the rest.
  let failure: unknown = null;
  for (const group of bySource.values()) {
    try {
      result.moved += await moveFrom(db, client, mailbox, group, (list) => restore(db, mailbox, list, true).then((n) => void (result.restored += n)));
    } catch (error) {
      if (!client.usable || error instanceof MoveUnsupportedError) throw error;
      failure ??= error;
    }
  }
  // Flag changes made on a placeholder waited for its real UID (the flag write-back skips placeholders).
  const flagsLeft = await db.selectFrom("pending_flag_ops").select("uid").where("mailbox_id", "=", account.mailboxId).where("uid", "<", String(2 ** 32)).limit(1).executeTakeFirst();
  if (flagsLeft) await enqueueMailJob(db, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${account.mailboxId}` });
  if (failure) throw failure;
  return result;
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
    // A COPY that is already done (an earlier run failed before the source was removed): only the removal is left, so a
    // retry never copies twice.
    const copied = group.filter((r) => r.copied_uid !== null);
    if (copied.length) await expunge(client, copied.map((r) => Number(r.from_uid)));
    for (const to of new Set(copied.map((r) => r.to_folder_id))) {
      const list = copied.filter((r) => r.to_folder_id === to);
      await settle(db, mailbox, list, new Map(list.map((r) => [Number(r.from_uid), Number(r.copied_uid)])), list[0]!.to_now);
      moved += list.length;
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
          const map = res.uidMap ?? new Map<number, number>();
          // Recorded before the source is touched: a failure from here on never leads to a second COPY.
          await db.transaction().execute(async (trx) => {
            for (const r of chunk) {
              const uid = map.get(Number(r.from_uid));
              if (uid !== undefined) await trx.updateTable("pending_moves").set({ copied_uid: uid, updated_at: sql<Date>`now()` }).where("id", "=", r.id).execute();
            }
          });
          await expunge(client, uids);
          await settle(db, mailbox, chunk, map, res.uidValidity?.toString() ?? null);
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
 * After the server moved the messages: each placeholder takes its new UID (COPYUID). A move the user changed meanwhile
 * (moved on to another folder) continues from where the message is on the server now. Without a COPYUID entry the
 * placeholder goes and the sync reads the message in the target as new mail.
 */
async function settle(db: Kysely<Database>, mailbox: MailboxRef, rows: Row[], map: Map<number, number> | null, targetUidvalidity: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockThreads(trx, mailbox.mailboxId);
    const now = await trx
      .selectFrom("pending_moves")
      .select(["id", "to_folder_id", "local_uid"])
      .where("id", "in", rows.map((r) => r.id))
      .forUpdate()
      .execute();
    const current = new Map(now.map((r) => [r.id, r]));
    const dropped: string[] = [];
    for (const r of rows) {
      const cur = current.get(r.id);
      if (!cur) continue; // restored meanwhile (folder purge): the sync reads both folders
      const uid = map?.get(Number(r.from_uid));
      const known = uid !== undefined && targetUidvalidity !== null && targetUidvalidity === r.to_now;
      if (known && cur.to_folder_id === r.to_folder_id) {
        const taken = await trx.selectFrom("message_locations").select("uid").where("folder_id", "=", r.to_folder_id).where("uid", "=", String(uid)).executeTakeFirst();
        if (taken) await trx.deleteFrom("message_locations").where("folder_id", "=", r.to_folder_id).where("uid", "=", r.local_uid).execute();
        else await trx.updateTable("message_locations").set({ uid: String(uid), updated_at: sql<Date>`now()` }).where("folder_id", "=", r.to_folder_id).where("uid", "=", r.local_uid).execute();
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

/** Puts moves back to their source (`restorePendingMoves`); `fullDiff`: both folders re-read every flag next pass. */
async function restore(db: Kysely<Database>, mailbox: MailboxRef, rows: Row[], fullDiff: boolean): Promise<number> {
  if (!rows.length) return 0;
  return db.transaction().execute(async (trx) => {
    const res = await restorePendingMoves(trx, mailbox, rows.map((r) => r.id));
    if (fullDiff) {
      const folders = [...new Set(rows.flatMap((r) => [r.from_folder_id, r.to_folder_id]))];
      await trx.updateTable("folders").set({ full_diff_requested_at: sql<Date>`clock_timestamp()`, updated_at: sql<Date>`now()` }).where("id", "in", folders).execute();
    }
    await afterLocationLoss(trx, mailbox, res.messageIds);
    return res.restored + res.removed;
  });
}

/** After the last attempt failed: every pending move of the mailbox goes back to its source (ADR-032). */
export async function revertPendingMoves(db: Kysely<Database>, tenantId: string, mailboxId: string): Promise<number> {
  const rows = await load(db, { tenantId, mailboxId } as MailboxAccount);
  return restore(db, { tenantId, mailboxId }, rows, true);
}

