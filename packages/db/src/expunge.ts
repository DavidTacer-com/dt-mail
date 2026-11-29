import { sql, type Kysely } from "kysely";
import { deleteOrphanMessages, lockMailboxExclusive, lockThreads, refreshDerivedFlags, refreshThreads, type MailboxRef, type MailChanges } from "./mail-state.js";
import { isLocalUid } from "./moves.js";
import type { Database } from "./schema.js";

// "Delete forever" (TASK-023-1, ADR-044): the user's locations go locally at once, in the caller's transaction, and
// every message copy the server still has becomes a `pending_expunges` row for the worker's `writeback.expunge` job
// (\Deleted + UID EXPUNGE). Nothing can be undone: the rows are gone, and so is the message once it has no location left.

export const WRITEBACK_EXPUNGE = "writeback.expunge";

/** Locations deleted per statement (a whole Trash can hold tens of thousands). */
const LOCATION_CHUNK = 2000;

/** A location (`uid` as a decimal string) of the mailbox. */
export interface LocationRef {
  folderId: string;
  uid: string;
}

export interface ExpungeOutcome {
  /** Locations removed locally. */
  removed: number;
  /** Server copies queued for the worker (a move not yet written adds its source as well). */
  queued: number;
  /** Messages touched (deleted, or kept with their other locations). */
  messageIds: string[];
  changes: MailChanges;
}

/**
 * Deletes the given locations of one mailbox forever, locally, and queues the server side. Takes the exclusive envelope
 * lock of the mailbox (a concurrent envelope batch could otherwise give a message we delete as an orphan a new location)
 * and its thread lock. A location that is a move not yet on the server (TASK-013-2) is still at its source there: the
 * source is queued and the pending move goes; a move whose COPY is done queues both the copy and the source. Messages
 * left without a location are deleted (body and attachment rows cascade). Returns the change records; the caller
 * records them last (`recordMailChanges`) and queues the job (`enqueueExpunge`) when `queued > 0`.
 */
export async function expungeLocally(trx: Kysely<Database>, mailbox: MailboxRef, locations: readonly LocationRef[]): Promise<ExpungeOutcome> {
  const out: ExpungeOutcome = { removed: 0, queued: 0, messageIds: [], changes: {} };
  if (!locations.length) return out;
  await lockMailboxExclusive(trx, mailbox.mailboxId);
  await lockThreads(trx, mailbox.mailboxId);
  const messageIds = new Set<string>();
  const threadIds = new Set<string>();
  const visible = new Set<string>();
  for (let i = 0; i < locations.length; i += LOCATION_CHUNK) {
    const chunk = locations.slice(i, i + LOCATION_CHUNK);
    const rows = await sql<{ folder_id: string; uid: string; message_id: string; thread_id: string | null; uidvalidity: string | null }>`
      with v as (select unnest(${chunk.map((l) => l.folderId)}::uuid[]) as folder_id, unnest(${chunk.map((l) => l.uid)}::bigint[]) as uid)
      select l.folder_id, l.uid::text as uid, l.message_id, m.thread_id, f.uidvalidity::text as uidvalidity
      from v join message_locations l on l.folder_id = v.folder_id and l.uid = v.uid
      join folders f on f.id = l.folder_id and f.mailbox_id = ${mailbox.mailboxId}
      join messages m on m.id = l.message_id
      for update of l`.execute(trx);
    if (!rows.rows.length) continue;
    // Moves into these locations that the worker has not finished (placeholder, or COPY done and the source left).
    const moves = await sql<{ id: string; from_folder_id: string; from_uid: string; from_uidvalidity: string; to_folder_id: string; local_uid: string; copied_uid: string | null }>`
      with v as (select unnest(${rows.rows.map((r) => r.folder_id)}::uuid[]) as folder_id, unnest(${rows.rows.map((r) => r.uid)}::bigint[]) as uid)
      select p.id, p.from_folder_id, p.from_uid::text as from_uid, p.from_uidvalidity::text as from_uidvalidity, p.to_folder_id, p.local_uid::text as local_uid, p.copied_uid::text as copied_uid
      from pending_moves p join v on p.to_folder_id = v.folder_id and (p.local_uid = v.uid or p.copied_uid = v.uid)
      where p.mailbox_id = ${mailbox.mailboxId}
      for update of p`.execute(trx);
    const queue: { folderId: string; uid: string; uidvalidity: string }[] = [];
    for (const r of rows.rows) {
      const move = moves.rows.find((p) => p.to_folder_id === r.folder_id && (isLocalUid(r.uid) ? p.local_uid === r.uid : p.copied_uid === r.uid));
      if (move) queue.push({ folderId: move.from_folder_id, uid: move.from_uid, uidvalidity: move.from_uidvalidity });
      // The location itself is on the server unless it is a placeholder; a folder without UIDVALIDITY has nothing there.
      if (!isLocalUid(r.uid) && r.uidvalidity !== null) queue.push({ folderId: r.folder_id, uid: r.uid, uidvalidity: r.uidvalidity });
      messageIds.add(r.message_id);
      if (r.thread_id) {
        threadIds.add(r.thread_id);
        visible.add(r.message_id);
      }
    }
    if (moves.rows.length) await trx.deleteFrom("pending_moves").where("id", "in", moves.rows.map((p) => p.id)).execute();
    if (queue.length) {
      const res = await sql`
        insert into pending_expunges (folder_id, uid, uidvalidity, tenant_id, mailbox_id)
        select f, u, uv, ${mailbox.tenantId}::uuid, ${mailbox.mailboxId}::uuid
        from unnest(${queue.map((q) => q.folderId)}::uuid[], ${queue.map((q) => q.uid)}::bigint[], ${queue.map((q) => q.uidvalidity)}::bigint[]) as x(f, u, uv)
        on conflict (folder_id, uid) do nothing`.execute(trx);
      out.queued += Number(res.numAffectedRows ?? 0);
    }
    const del = await sql`
      delete from message_locations l
      using (select unnest(${rows.rows.map((r) => r.folder_id)}::uuid[]) as folder_id, unnest(${rows.rows.map((r) => r.uid)}::bigint[]) as uid) v
      where l.folder_id = v.folder_id and l.uid = v.uid`.execute(trx);
    out.removed += Number(del.numAffectedRows ?? 0);
  }
  const candidates = [...messageIds];
  const deleted = new Set(await deleteOrphanMessages(trx, mailbox, candidates));
  const kept = candidates.filter((id) => !deleted.has(id));
  await refreshDerivedFlags(trx, kept);
  const refreshed = await refreshThreads(trx, mailbox, [...threadIds]);
  out.messageIds = candidates;
  out.changes = {
    messageUpserts: kept.filter((id) => visible.has(id)),
    messageDeletes: [...deleted].filter((id) => visible.has(id)),
    threadUpserts: refreshed.upserted,
    threadDeletes: refreshed.deleted,
  };
  return out;
}
