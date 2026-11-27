import { sql, type Kysely } from "kysely";
import { lockThreads, recordMailChanges, refreshDerivedFlags, refreshThreads, threadsOf, type MailboxRef } from "./mail-state.js";
import type { Database } from "./schema.js";

// Local moves (TASK-013-2, ADR-033). A moved location keeps its row (flags, pending flag changes) and goes to the target
// folder under a placeholder UID until the worker has moved the message on the server; `pending_moves` remembers the
// source. Every sync query bounds UIDs by the server's UIDNEXT, so it never touches a placeholder.

/** Placeholder UIDs start here (IMAP UIDs are 32-bit). */
export const LOCAL_UID_BASE = 4294967296;
export const isLocalUid = (uid: string | number | bigint) => BigInt(uid) >= BigInt(LOCAL_UID_BASE);

/** A location (`uid` as a decimal string) to move to `toFolderId`, a folder of the same mailbox. */
export interface LocalMove {
  folderId: string;
  uid: string;
  toFolderId: string;
}

export interface MovedLocation {
  messageId: string;
  fromFolderId: string;
  toFolderId: string;
  /** The placeholder UID the location has in the target now (identifies exactly this copy for an undo). */
  uid: string;
}

/**
 * Moves the given locations of one mailbox locally, in the caller's transaction: a real location becomes a placeholder
 * in the target with a `pending_moves` row; a placeholder (moved again before the write-back) only changes its target.
 * Records the change records last. Lock order: take `lockThreads` for every mailbox of the transaction first (in id
 * order) when moving in several mailboxes.
 */
export async function applyLocalMoves(trx: Kysely<Database>, mailbox: MailboxRef, moves: readonly LocalMove[]): Promise<MovedLocation[]> {
  const todo = moves.filter((m) => m.folderId !== m.toFolderId);
  if (!todo.length) return [];
  await lockThreads(trx, mailbox.mailboxId);
  const local = todo.filter((m) => isLocalUid(m.uid));
  const real = todo.filter((m) => !isLocalUid(m.uid));
  const moved: MovedLocation[] = [];
  if (local.length) {
    // Moved again before the write-back: the pending move gets the new target (a move back to the source is cancelled
    // by the worker without an IMAP command).
    const rows = await sql<{ message_id: string; folder_id: string; to_folder_id: string; uid: string }>`
      with v as (
        select unnest(${local.map((m) => m.folderId)}::uuid[]) as folder_id, unnest(${local.map((m) => m.uid)}::bigint[]) as uid,
               unnest(${local.map((m) => m.toFolderId)}::uuid[]) as to_folder_id
      ), pm as (
        update pending_moves p set to_folder_id = v.to_folder_id, updated_at = now()
        from v where p.mailbox_id = ${mailbox.mailboxId} and p.to_folder_id = v.folder_id and p.local_uid = v.uid
        returning p.local_uid, v.folder_id, v.to_folder_id
      )
      update message_locations l set folder_id = pm.to_folder_id, updated_at = now()
      from pm where l.folder_id = pm.folder_id and l.uid = pm.local_uid
      returning l.message_id, pm.folder_id, pm.to_folder_id, l.uid::text as uid`.execute(trx);
    for (const r of rows.rows) moved.push({ messageId: r.message_id, fromFolderId: r.folder_id, toFolderId: r.to_folder_id, uid: r.uid });
  }
  if (real.length) {
    const rows = await sql<{ message_id: string; folder_id: string; to_folder_id: string; uid: string }>`
      with v as (
        select unnest(${real.map((m) => m.folderId)}::uuid[]) as folder_id, unnest(${real.map((m) => m.uid)}::bigint[]) as uid,
               unnest(${real.map((m) => m.toFolderId)}::uuid[]) as to_folder_id
      ), src as (
        select l.folder_id, l.uid, l.message_id, v.to_folder_id, f.uidvalidity, nextval('local_uid_seq') as local_uid
        from v join message_locations l on l.folder_id = v.folder_id and l.uid = v.uid
        join folders f on f.id = l.folder_id
        join folders t on t.id = v.to_folder_id and t.mailbox_id = f.mailbox_id
        where f.mailbox_id = ${mailbox.mailboxId} and f.uidvalidity is not null
        for update of l
      ), pm as (
        insert into pending_moves (tenant_id, mailbox_id, message_id, from_folder_id, from_uidvalidity, from_uid, to_folder_id, local_uid)
        select ${mailbox.tenantId}, ${mailbox.mailboxId}, message_id, folder_id, uidvalidity, uid, to_folder_id, local_uid from src
        -- A source that already has a pending move: the location the sync read again in the folder a moved-on move
        -- continues from (review round 1). It stays; the pending move carries the message.
        on conflict (from_folder_id, from_uid) do nothing
        returning from_folder_id, from_uid, to_folder_id, local_uid
      )
      update message_locations l set folder_id = pm.to_folder_id, uid = pm.local_uid, updated_at = now()
      from pm where l.folder_id = pm.from_folder_id and l.uid = pm.from_uid
      returning l.message_id, pm.from_folder_id as folder_id, pm.to_folder_id, pm.local_uid::text as uid`.execute(trx);
    for (const r of rows.rows) moved.push({ messageId: r.message_id, fromFolderId: r.folder_id, toFolderId: r.to_folder_id, uid: r.uid });
  }
  if (moved.length) {
    // Folder membership changed (views); counts and flags did not.
    const messageIds = [...new Set(moved.map((m) => m.messageId))];
    await recordMailChanges(trx, mailbox, { messageUpserts: messageIds, threadUpserts: await threadsOf(trx, mailbox, messageIds) });
  }
  return moved;
}

/** What a revert or cancel changed: messages that lost a location (the caller deletes orphans) and the rest. */
export interface MoveRestore {
  restored: number;
  removed: number;
  messageIds: string[];
}

/**
 * Puts the given pending moves back to their source, in the caller's transaction (thread lock taken here): the location
 * returns to (`from_folder_id`, `from_uid`) when the source folder still has that UIDVALIDITY and nothing occupies the
 * UID, else the placeholder is dropped (the sync reads the source again). A move whose COPY is done (`copied_uid`: the
 * location is the real copy already) has both messages on the server: the source location is added back. Both folders
 * do a full flag diff on their next pass: while the location was a placeholder, server changes to the source UID were
 * not applied (review round 1). `expected` (id → `to_folder_id` as the caller read it) skips rows the user moved on
 * meanwhile. The rows are deleted. Derived flags and threads follow; the caller records changes and deletes messages
 * left without a location (`messageIds`).
 */
export async function restorePendingMoves(
  trx: Kysely<Database>,
  mailbox: MailboxRef,
  moveIds: readonly string[],
  expected?: ReadonlyMap<string, string>,
): Promise<MoveRestore> {
  const out: MoveRestore = { restored: 0, removed: 0, messageIds: [] };
  if (!moveIds.length) return out;
  await lockThreads(trx, mailbox.mailboxId);
  const all = await trx
    .selectFrom("pending_moves as p")
    .innerJoin("folders as f", "f.id", "p.from_folder_id")
    .select(["p.id", "p.message_id", "p.from_folder_id", "p.from_uid", "p.from_uidvalidity", "p.to_folder_id", "p.local_uid", "p.copied_uid", "f.uidvalidity"])
    .where("p.mailbox_id", "=", mailbox.mailboxId)
    .where("p.id", "in", [...moveIds])
    .forUpdate("p")
    .execute();
  const rows = all.filter((r) => r.copied_uid !== null || !expected?.has(r.id) || expected.get(r.id) === r.to_folder_id);
  for (const r of rows) {
    const sourceOk = r.uidvalidity === r.from_uidvalidity;
    const free =
      sourceOk && !(await trx.selectFrom("message_locations").select("uid").where("folder_id", "=", r.from_folder_id).where("uid", "=", r.from_uid).executeTakeFirst());
    if (r.copied_uid !== null) {
      if (free) {
        await sql`insert into message_locations (folder_id, uid, tenant_id, message_id, seen, flagged, answered, draft)
          select ${r.from_folder_id}::uuid, ${r.from_uid}::bigint, tenant_id, id, seen, flagged, answered, draft
          from messages where id = ${r.message_id}::uuid
          on conflict do nothing`.execute(trx);
        out.restored++;
      }
    } else if (free) {
      await trx.updateTable("message_locations").set({ folder_id: r.from_folder_id, uid: r.from_uid, updated_at: sql<Date>`now()` }).where("folder_id", "=", r.to_folder_id).where("uid", "=", r.local_uid).execute();
      out.restored++;
    } else {
      await trx.deleteFrom("message_locations").where("folder_id", "=", r.to_folder_id).where("uid", "=", r.local_uid).execute();
      out.removed++;
    }
    out.messageIds.push(r.message_id);
  }
  if (rows.length) {
    await trx.deleteFrom("pending_moves").where("id", "in", rows.map((r) => r.id)).execute();
    await trx
      .updateTable("folders")
      .set({ full_diff_requested_at: sql<Date>`clock_timestamp()`, updated_at: sql<Date>`now()` })
      .where("id", "in", [...new Set(rows.flatMap((r) => [r.from_folder_id, r.to_folder_id]))])
      .execute();
  }
  out.messageIds = [...new Set(out.messageIds)];
  await refreshDerivedFlags(trx, out.messageIds);
  await refreshThreads(trx, mailbox, await threadsOf(trx, mailbox, out.messageIds));
  return out;
}
