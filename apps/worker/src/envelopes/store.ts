import { sql, type Database, type Kysely } from "@dt-mail/db";
import { recordMailChanges, type MailChanges } from "../changes.js";
import type { MailboxRef } from "../folders/store.js";
import { lockThreads, refreshDerivedFlags, refreshThreads, restorePendingMoves, threadsOf } from "@dt-mail/db";
export { refreshDerivedFlags } from "@dt-mail/db";
import type { EnvelopeRow } from "./parse.js";

/** Server state of a folder when the initial pass (re)starts on it. */
export interface FolderSnapshot {
  uidvalidity: string;
  uidnext: string;
  highestmodseq: string | null;
}

/** The folder changed under us (UIDVALIDITY moved or the row went away): the batch is not applied. */
export class FolderChangedError extends Error {
  constructor(reason: string) {
    super(`folder changed during sync: ${reason}`);
    this.name = "FolderChangedError";
  }
}

/** Messages per orphan-delete statement (see deleteOrphanMessages). */
const ORPHAN_CHUNK = 2000;
/** Locations deleted per statement when folders are purged or reset (`detachFolders`). */
const LOCATION_CHUNK = 5000;

const lockFolder = (trx: Kysely<Database>, folderId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`envelopes:${folderId}`}, 0))`.execute(trx);

/**
 * Mailbox-wide lock between writers of locations (shared: envelope batches of any folder) and removers of locations
 * (exclusive: UIDVALIDITY reset, folder purge). Without it a removal could delete a message as "orphaned" while a
 * concurrent batch of another folder was giving it a new location (found in review round 1: the NOT EXISTS check
 * runs on the remover's snapshot). Lock order: mailbox lock before folder lock.
 */
export const lockMailboxShared = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock_shared(hashtextextended(${`envelopes-mailbox:${mailboxId}`}, 0))`.execute(trx);
export const lockMailboxExclusive = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`envelopes-mailbox:${mailboxId}`}, 0))`.execute(trx);

/**
 * Removes every location of the given folders (or the folders themselves, locations cascade), deletes messages left
 * without a location and recomputes the derived flags of messages that keep other locations. Call inside a
 * transaction; takes the exclusive mailbox lock. Returns the change records; the caller records them last in its
 * transaction (`recordMailChanges`).
 */
export async function detachFolders(
  trx: Kysely<Database>,
  mailbox: MailboxRef,
  folderIds: readonly string[],
  what: "locations" | "folders",
): Promise<MailChanges> {
  if (!folderIds.length) return {};
  await lockMailboxExclusive(trx, mailbox.mailboxId);
  await lockThreads(trx, mailbox.mailboxId);
  // Pending moves from or to these folders go back to their source first (TASK-013-2): a placeholder in a purged
  // target would take the only local copy of a message that is still in the source on the server.
  const moves = await trx
    .selectFrom("pending_moves")
    .select(["id", "message_id"])
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where((eb) => eb.or([eb("from_folder_id", "in", folderIds), eb("to_folder_id", "in", folderIds)]))
    .execute();
  const restored = moves.length ? (await restorePendingMoves(trx, mailbox, moves.map((m) => m.id))).messageIds : [];
  const affected = await trx
    .selectFrom("message_locations")
    .innerJoin("messages", "messages.id", "message_locations.message_id")
    .select(["message_locations.message_id", "messages.thread_id"])
    .distinct()
    .where("message_locations.folder_id", "in", folderIds)
    .execute();
  // Threads of the affected messages, from the same read (a second 70 000-row join timed out under load; TASK-012-1).
  const threads = [...new Set([...affected.map((r) => r.thread_id).filter((x): x is string => x !== null), ...(await threadsOf(trx, mailbox, restored))])];
  // Only the affected messages can have lost their last location: no scan of the whole mailbox.
  const candidates = [...new Set([...affected.map((r) => r.message_id), ...restored])];
  // Locations go in chunks before the folder: one cascade of a 70 000-message folder (a foreign-key trigger per row for
  // `pending_flag_ops`) took 0.7 s idle in one statement and passed the statement timeout under load (TASK-012-1 flake).
  const located = [...new Set(affected.map((r) => r.message_id))];
  for (let i = 0; i < located.length; i += LOCATION_CHUNK) {
    await trx.deleteFrom("message_locations").where("folder_id", "in", folderIds).where(sql<boolean>`message_id = any(${located.slice(i, i + LOCATION_CHUNK)}::uuid[])`).execute();
  }
  // Whatever is left (nothing, under the locks above) goes with the folder or here.
  if (what === "folders") await trx.deleteFrom("folders").where("id", "in", folderIds).execute();
  else await trx.deleteFrom("message_locations").where("folder_id", "in", folderIds).execute();
  const deleted = new Set(await deleteOrphanMessages(trx, mailbox, candidates));
  const kept = candidates.filter((id) => !deleted.has(id));
  await refreshDerivedFlags(trx, kept);
  // Counts and snippets follow; threads left without messages go.
  const refreshed = await refreshThreads(trx, mailbox, threads);
  // Only threaded messages were ever visible to clients (review round 1): no records for the others.
  const visible = new Set([...affected.filter((r) => r.thread_id !== null).map((r) => r.message_id), ...restored]);
  return {
    messageUpserts: kept.filter((id) => visible.has(id)),
    messageDeletes: [...deleted].filter((id) => visible.has(id)),
    threadUpserts: refreshed.upserted,
    threadDeletes: refreshed.deleted,
  };
}

/**
 * Deletes the messages of the mailbox that no longer have any location (their folder was purged or reset, or they were
 * expunged); their ids. `candidates` limits the check to those messages (an expunge of one message must not scan the
 * whole mailbox).
 */
export async function deleteOrphanMessages(trx: Kysely<Database>, mailbox: MailboxRef, candidates?: readonly string[]): Promise<string[]> {
  if (candidates && !candidates.length) return [];
  const run = async (ids?: readonly string[]) => {
    let q = trx
      .deleteFrom("messages")
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId);
    if (ids) q = q.where(sql<boolean>`id = any(${[...ids]}::uuid[])`);
    const rows = await q
      .where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom("message_locations").select("uid").whereRef("message_locations.message_id", "=", "messages.id"))),
      )
      .returning("id")
      .execute();
    return rows.map((r) => r.id);
  };
  if (!candidates) return run();
  // Every deleted message fires six foreign-key checks (locations, bodies, attachments, two draft links, pending moves): 70 000 in one
  // statement took 4.3 s idle and passed the 10 s statement timeout under load (TASK-012-1). Chunks keep each statement
  // short; the transaction stays one.
  const out: string[] = [];
  for (let i = 0; i < candidates.length; i += ORPHAN_CHUNK) out.push(...(await run(candidates.slice(i, i + ORPHAN_CHUNK))));
  return out;
}

/**
 * Starts (or restarts) the initial pass of a folder. First time: records UIDVALIDITY, UIDNEXT and HIGHESTMODSEQ
 * and sets the floor to UIDNEXT. UIDVALIDITY changed since the last run: every location of the folder is dropped
 * (the UIDs mean other messages now, RFC 9051 §2.3.1.1), messages left without a location are deleted, and the pass
 * starts again. Otherwise the stored progress is kept, so an interrupted pass resumes where it stopped.
 */
export async function beginFolderPass(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folderId: string,
  snap: FolderSnapshot,
): Promise<{ floor: number; done: boolean; reset: boolean }> {
  return db.transaction().execute(async (trx) => {
    // Exclusive: a reset below removes locations (see lockMailboxShared). One short transaction per folder and run.
    await lockMailboxExclusive(trx, mailbox.mailboxId);
    await lockFolder(trx, folderId);
    const row = await trx
      .selectFrom("folders")
      .select(["uidvalidity", "initial_sync_floor", "initial_synced_at"])
      .where("id", "=", folderId)
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new FolderChangedError("folder row gone");

    const reset = row.uidvalidity !== null && row.uidvalidity !== snap.uidvalidity;
    const changes = reset ? await detachFolders(trx, mailbox, [folderId], "locations") : {};
    if (reset || row.uidvalidity === null || row.initial_sync_floor === null) {
      await trx
        .updateTable("folders")
        .set({
          uidvalidity: snap.uidvalidity,
          uidnext: snap.uidnext,
          highestmodseq: snap.highestmodseq,
          initial_sync_floor: snap.uidnext,
          initial_synced_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where("id", "=", folderId)
        .execute();
      // Last in the transaction: the per-user change lock is the last lock taken.
      await recordMailChanges(trx, mailbox, changes);
      return { floor: Number(snap.uidnext), done: false, reset };
    }
    return { floor: Number(row.initial_sync_floor), done: row.initial_synced_at !== null, reset: false };
  });
}

export interface BatchResult {
  /** New `messages` rows. */
  messages: number;
  /** Locations written (new or refreshed). */
  locations: number;
  /** Messages of the batch (new and existing), for threading and thread aggregates. */
  messageIds: string[];
}

/**
 * Stores one batch of envelopes of one folder and moves the folder's floor down to `floor`, in one transaction.
 * Idempotent: a batch stored twice (crash after commit, before the next fetch) leaves the same rows. A message
 * already known from another folder (same identity key) gets only a new location. Applies nothing when the
 * folder's UIDVALIDITY is no longer `uidvalidity`.
 */
export async function storeEnvelopeBatch(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folder: { id: string; uidvalidity: string },
  rows: readonly EnvelopeRow[],
  floor: number,
): Promise<BatchResult> {
  return db.transaction().execute(async (trx) => {
    await lockMailboxShared(trx, mailbox.mailboxId);
    await lockFolder(trx, folder.id);
    // The batch writes messages rows (upsert, derived flags) that threading also writes: same lock order everywhere,
    // mailbox → folder → thread → rows (a row deadlock with threadMessages was reproduced in review round 1).
    await lockThreads(trx, mailbox.mailboxId);
    const current = await trx.selectFrom("folders").select("uidvalidity").where("id", "=", folder.id).executeTakeFirst();
    if (!current || current.uidvalidity !== folder.uidvalidity) throw new FolderChangedError("uidvalidity changed");

    let created = 0;
    const idByKey = new Map<string, string>();
    // Messages whose location was added or changed, or whose derived flags changed: only those are new to clients.
    const changed = new Set<string>();
    if (rows.length) {
      // One row per identity key in this batch (a folder can hold the same message twice under two UIDs), sorted so
      // concurrent batches of two folders lock shared messages in the same order (no deadlock).
      const unique = [...new Map(rows.map((r) => [r.identityKey, r])).values()].sort((a, b) =>
        a.identityKey < b.identityKey ? -1 : a.identityKey > b.identityKey ? 1 : 0,
      );
      const inserted = await trx
        .insertInto("messages")
        .values(
          unique.map((r) => ({
            tenant_id: mailbox.tenantId,
            mailbox_id: mailbox.mailboxId,
            identity_key: r.identityKey,
            message_id_hdr: r.messageIdHdr,
            in_reply_to: r.inReplyTo,
            references: r.references,
            subject: r.subject,
            from_addrs: JSON.stringify(r.from),
            to_addrs: JSON.stringify(r.to),
            cc_addrs: JSON.stringify(r.cc),
            bcc_addrs: JSON.stringify(r.bcc),
            reply_to_addrs: JSON.stringify(r.replyTo),
            sent_at: r.sentAt,
            received_at: r.receivedAt,
            size: r.size,
            has_attachments: r.hasAttachments,
          })),
        )
        .onConflict((oc) =>
          oc.columns(["mailbox_id", "identity_key"]).doUpdateSet({
            // Keep the earliest arrival of the message in any folder.
            received_at: sql<Date>`least(messages.received_at, excluded.received_at)`,
          }),
        )
        .returning(["id", "identity_key", sql<boolean>`(xmax = 0)`.as("created")])
        .execute();
      for (const r of inserted) {
        idByKey.set(r.identity_key, r.id);
        if (r.created) created++;
      }

      await trx
        .insertInto("message_locations")
        .values(
          rows.map((r) => ({
            folder_id: folder.id,
            uid: r.uid,
            tenant_id: mailbox.tenantId,
            message_id: idByKey.get(r.identityKey)!,
            modseq: r.modseq,
            seen: r.seen,
            flagged: r.flagged,
            answered: r.answered,
            draft: r.draft,
            keywords: r.keywords,
          })),
        )
        .onConflict((oc) =>
          oc.columns(["folder_id", "uid"]).doUpdateSet((eb) => ({
            message_id: eb.ref("excluded.message_id"),
            modseq: eb.ref("excluded.modseq"),
            // A pending user change keeps its local value until the write-back (TASK-013-1).
            seen: sql<boolean>`case when exists (select 1 from pending_flag_ops p where p.folder_id = message_locations.folder_id and p.uid = message_locations.uid and p.flag = ${"\\Seen"}) then message_locations.seen else excluded.seen end`,
            flagged: sql<boolean>`case when exists (select 1 from pending_flag_ops p where p.folder_id = message_locations.folder_id and p.uid = message_locations.uid and p.flag = ${"\\Flagged"}) then message_locations.flagged else excluded.flagged end`,
            answered: eb.ref("excluded.answered"),
            draft: eb.ref("excluded.draft"),
            keywords: eb.ref("excluded.keywords"),
            updated_at: sql<Date>`now()`,
          }))
          // A row stored again unchanged (resume after a crash, an unchanged re-read) is left alone and returns nothing.
          .where(
            sql<boolean>`(message_locations.message_id, message_locations.modseq, message_locations.seen, message_locations.flagged,
              message_locations.answered, message_locations.draft, message_locations.keywords)
              is distinct from (excluded.message_id, excluded.modseq, excluded.seen, excluded.flagged, excluded.answered,
              excluded.draft, excluded.keywords)`,
          ),
        )
        .returning("message_id")
        .execute()
        .then((rows) => rows.forEach((r) => changed.add(r.message_id)));

      for (const id of await refreshDerivedFlags(trx, [...idByKey.values()])) changed.add(id);
      for (const id of await linkDrafts(trx, mailbox, rows, idByKey)) changed.add(id);
    }
    // Messages already in a thread changed (flags, a new folder), so did their threads: refreshed here, so the thread
    // record describes the committed state (review round 1). New messages become visible with their thread, so threading
    // records them (threadMessages).
    const threaded = changed.size
      ? await trx
          .selectFrom("messages")
          .select("id")
          .where("mailbox_id", "=", mailbox.mailboxId)
          .where("id", "in", [...changed])
          .where("thread_id", "is not", null)
          .execute()
      : [];
    const refreshed = await refreshThreads(
      trx,
      mailbox,
      await threadsOf(
        trx,
        mailbox,
        threaded.map((r) => r.id),
      ),
    );

    await trx
      .updateTable("folders")
      // Never up: a slower concurrent run must not undo progress (review round 1).
      .set({
        initial_sync_floor: sql<string>`least(coalesce(initial_sync_floor, ${floor}), ${floor})`,
        last_synced_at: sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      })
      .where("id", "=", folder.id)
      .execute();
    await recordMailChanges(trx, mailbox, { messageUpserts: threaded.map((r) => r.id), threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
    return { messages: created, locations: rows.length, messageIds: [...idByKey.values()] };
  });
}

/**
 * Sets `messages.draft_id` from the `X-DT-Draft-Id` header (TASK-031-3), only on messages flagged `\Draft` here and
 * only for a draft of the same tenant and mailbox (any sender can write the header; a sent copy that still carries it
 * never becomes "editable"). The draft row is always committed before its IMAP copy exists: TASK-018's `draft.append`
 * job is enqueued in the transaction that writes the row. A message without the header keeps its link. Returns the
 * messages whose link changed.
 */
async function linkDrafts(trx: Kysely<Database>, mailbox: MailboxRef, rows: readonly EnvelopeRow[], idByKey: Map<string, string>): Promise<string[]> {
  const pairs = [...new Map(rows.filter((r) => r.draftId && r.draft).map((r) => [idByKey.get(r.identityKey)!, r.draftId!])).entries()];
  if (!pairs.length) return [];
  const res = await sql<{ id: string }>`
    update messages m set draft_id = v.d, updated_at = now()
    from (select unnest(${pairs.map((p) => p[0])}::uuid[]) as id, unnest(${pairs.map((p) => p[1])}::uuid[]) as d) v
    where m.id = v.id and m.tenant_id = ${mailbox.tenantId} and m.mailbox_id = ${mailbox.mailboxId}
      and m.draft_id is distinct from v.d
      and exists (select 1 from drafts x where x.id = v.d and x.tenant_id = m.tenant_id and x.mailbox_id = m.mailbox_id)
    returning m.id`.execute(trx);
  return res.rows.map((r) => r.id);
}


/** Location flags as the server reports them (FETCH FLAGS). */
export interface FlagRow {
  uid: number;
  modseq: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  keywords: string[];
}

/**
 * Incremental sync (TASK-012): applies flag changes to the folder's existing locations (unknown UIDs are ignored —
 * new mail goes through `storeEnvelopeBatch`), recomputes derived flags and the affected threads and records the
 * visible changes, in one transaction. Applies nothing when the folder's UIDVALIDITY moved. Returns the messages whose
 * stored state changed.
 */
export async function applyFlagChanges(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folder: { id: string; uidvalidity: string },
  rows: readonly FlagRow[],
): Promise<string[]> {
  if (!rows.length) return [];
  return db.transaction().execute(async (trx) => {
    await lockMailboxShared(trx, mailbox.mailboxId);
    await lockFolder(trx, folder.id);
    await lockThreads(trx, mailbox.mailboxId);
    const current = await trx.selectFrom("folders").select("uidvalidity").where("id", "=", folder.id).executeTakeFirst();
    if (!current || current.uidvalidity !== folder.uidvalidity) throw new FolderChangedError("uidvalidity changed");
    // A flag the user changed that the worker has not written to IMAP yet keeps its local value (TASK-013-1,
    // ADR-031): the server still shows the old one until the write-back ran.
    const pendingRows = await trx.selectFrom("pending_flag_ops").select(["uid", "flag", "value"]).where("folder_id", "=", folder.id).execute();
    const pending = new Map<string, boolean>(pendingRows.map((p) => [`${p.uid}|${p.flag}`, p.value]));
    const keep = (r: FlagRow): FlagRow => {
      const seen = pending.get(`${r.uid}|\\Seen`);
      const flagged = pending.get(`${r.uid}|\\Flagged`);
      return seen === undefined && flagged === undefined ? r : { ...r, seen: seen ?? r.seen, flagged: flagged ?? r.flagged };
    };
    const sorted = [...new Map(rows.map((r) => [r.uid, keep(r)])).values()].sort((a, b) => a.uid - b.uid);
    const changed = new Set<string>();
    for (let i = 0; i < sorted.length; i += 2000) {
      const part = sorted.slice(i, i + 2000);
      const res = await sql<{ message_id: string }>`
        update message_locations l set
          modseq = v.modseq, seen = v.seen, flagged = v.flagged, answered = v.answered, draft = v.draft,
          keywords = coalesce(v.keywords, '{}'), updated_at = now()
        from (
          select unnest(${part.map((r) => String(r.uid))}::bigint[]) as uid,
                 unnest(${part.map((r) => r.modseq)}::bigint[]) as modseq,
                 unnest(${part.map((r) => r.seen)}::boolean[]) as seen,
                 unnest(${part.map((r) => r.flagged)}::boolean[]) as flagged,
                 unnest(${part.map((r) => r.answered)}::boolean[]) as answered,
                 unnest(${part.map((r) => r.draft)}::boolean[]) as draft,
                 unnest(${part.map((r) => JSON.stringify(r.keywords))}::jsonb[]) as kw
        ) v0, lateral (select v0.*, array(select jsonb_array_elements_text(v0.kw)) as keywords) v
        where l.folder_id = ${folder.id} and l.uid = v.uid
          and (l.seen, l.flagged, l.answered, l.draft, l.keywords) is distinct from (v.seen, v.flagged, v.answered, v.draft, v.keywords)
        returning l.message_id`.execute(trx);
      for (const r of res.rows) changed.add(r.message_id);
    }
    for (const id of await refreshDerivedFlags(trx, [...changed])) changed.add(id);
    const visible = changed.size
      ? (await trx.selectFrom("messages").select("id").where("mailbox_id", "=", mailbox.mailboxId).where("id", "in", [...changed]).where("thread_id", "is not", null).execute()).map((r) => r.id)
      : [];
    const refreshed = await refreshThreads(trx, mailbox, await threadsOf(trx, mailbox, visible));
    await recordMailChanges(trx, mailbox, { messageUpserts: visible, threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
    return [...changed];
  });
}

/**
 * Incremental sync (TASK-012): removes the locations of expunged UIDs of one folder, deletes messages left without a
 * location, refreshes the others and their threads and records the visible changes, in one transaction under the
 * exclusive mailbox lock (it removes locations, see lockMailboxShared). Applies nothing when UIDVALIDITY moved.
 */
export async function removeLocations(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folder: { id: string; uidvalidity: string },
  uids: readonly number[],
): Promise<{ locations: number; messages: number }> {
  if (!uids.length) return { locations: 0, messages: 0 };
  return db.transaction().execute(async (trx) => {
    await lockMailboxExclusive(trx, mailbox.mailboxId);
    await lockFolder(trx, folder.id);
    await lockThreads(trx, mailbox.mailboxId);
    const current = await trx.selectFrom("folders").select("uidvalidity").where("id", "=", folder.id).executeTakeFirst();
    if (!current || current.uidvalidity !== folder.uidvalidity) throw new FolderChangedError("uidvalidity changed");
    const gone = await sql<{ message_id: string; thread_id: string | null }>`
      delete from message_locations l using messages m
      where l.folder_id = ${folder.id} and l.uid = any(${uids.map(String)}::bigint[]) and m.id = l.message_id
      returning l.message_id, m.thread_id`.execute(trx);
    const affected = [...new Set(gone.rows.map((r) => r.message_id))];
    const visible = new Set(gone.rows.filter((r) => r.thread_id !== null).map((r) => r.message_id));
    const threads = [...new Set(gone.rows.map((r) => r.thread_id).filter((x): x is string => x !== null))];
    const deleted = new Set(await deleteOrphanMessages(trx, mailbox, affected));
    const kept = affected.filter((id) => !deleted.has(id));
    await refreshDerivedFlags(trx, kept);
    const refreshed = await refreshThreads(trx, mailbox, threads);
    await recordMailChanges(trx, mailbox, {
      messageUpserts: kept.filter((id) => visible.has(id)),
      messageDeletes: [...deleted].filter((id) => visible.has(id)),
      threadUpserts: refreshed.upserted,
      threadDeletes: refreshed.deleted,
    });
    return { locations: gone.rows.length, messages: deleted.size };
  });
}

/**
 * Moves a folder's sync state forward after a complete incremental pass: UIDNEXT and HIGHESTMODSEQ as the server
 * reported them when the pass opened the folder (changes after that are seen next time). Never backwards (except
 * `exactModseq`); nothing when UIDVALIDITY moved.
 */
export async function advanceFolder(
  db: Kysely<Database>,
  folder: { id: string; uidvalidity: string },
  snap: { uidnext: string; highestmodseq: string | null },
  options: { exactModseq?: boolean; clearFullDiff?: string | null } = {},
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockFolder(trx, folder.id);
    await trx
      .updateTable("folders")
      .set({
        uidnext: sql<string>`greatest(coalesce(uidnext, 0), ${snap.uidnext}::bigint)`,
        // exactModseq: the server's HIGHESTMODSEQ went backwards (index rebuild) and this pass did a full diff; keeping
        // the higher stored value would hide every change until the server catches up (review round 1).
        highestmodseq:
          snap.highestmodseq === null
            ? null
            : options.exactModseq
              ? snap.highestmodseq
              : sql<string>`greatest(coalesce(highestmodseq, 0), ${snap.highestmodseq}::bigint)`,
        // Only the request this pass read before its full diff; a newer one (a revert while the pass ran) stays.
        ...(options.clearFullDiff
          ? { full_diff_requested_at: sql<Date | null>`case when full_diff_requested_at::text = ${options.clearFullDiff} then null else full_diff_requested_at end` }
          : {}),
        last_synced_at: sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      })
      .where("id", "=", folder.id)
      .where("uidvalidity", "=", folder.uidvalidity)
      .execute();
  });
}

/** Marks the initial pass of a folder complete (the floor reached its oldest message). */
export async function finishFolderPass(db: Kysely<Database>, folder: { id: string; uidvalidity: string }): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockFolder(trx, folder.id);
    await trx
      .updateTable("folders")
      .set({ initial_synced_at: sql<Date>`now()`, last_synced_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
      .where("id", "=", folder.id)
      .where("uidvalidity", "=", folder.uidvalidity)
      .execute();
  });
}
