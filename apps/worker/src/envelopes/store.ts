import { sql, type Database, type Kysely } from "@dt-mail/db";
import { recordMailChanges, type MailChanges } from "../changes.js";
import type { MailboxRef } from "../folders/store.js";
import { lockThreads, refreshThreads, threadsOf, threadsOfFolders } from "../threads/assign.js";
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
  const affected = await trx
    .selectFrom("message_locations")
    .innerJoin("messages", "messages.id", "message_locations.message_id")
    .select(["message_locations.message_id", "messages.thread_id"])
    .distinct()
    .where("message_locations.folder_id", "in", folderIds)
    .execute();
  // Before the locations go: afterwards nothing links these threads to the folders.
  const threads = await threadsOfFolders(trx, mailbox, folderIds);
  if (what === "folders") await trx.deleteFrom("folders").where("id", "in", folderIds).execute();
  else await trx.deleteFrom("message_locations").where("folder_id", "in", folderIds).execute();
  const deleted = new Set(await deleteOrphanMessages(trx, mailbox));
  const kept = affected.map((r) => r.message_id).filter((id) => !deleted.has(id));
  await refreshDerivedFlags(trx, kept);
  // Counts and snippets follow; threads left without messages go.
  const refreshed = await refreshThreads(trx, mailbox, threads);
  // Only threaded messages were ever visible to clients (review round 1): no records for the others.
  const visible = new Set(affected.filter((r) => r.thread_id !== null).map((r) => r.message_id));
  return {
    messageUpserts: kept.filter((id) => visible.has(id)),
    messageDeletes: [...deleted].filter((id) => visible.has(id)),
    threadUpserts: refreshed.upserted,
    threadDeletes: refreshed.deleted,
  };
}

/** Deletes the messages of the mailbox that no longer have any location (their folder was purged or reset); their ids. */
export async function deleteOrphanMessages(trx: Kysely<Database>, mailbox: MailboxRef): Promise<string[]> {
  const rows = await trx
    .deleteFrom("messages")
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("message_locations").select("uid").whereRef("message_locations.message_id", "=", "messages.id"))),
    )
    .returning("id")
    .execute();
  return rows.map((r) => r.id);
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
            seen: eb.ref("excluded.seen"),
            flagged: eb.ref("excluded.flagged"),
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

/**
 * `messages.seen` = seen in every location; flagged / answered = in any; draft = in every location (a sent message
 * whose earlier version is still in Drafts under the same Message-ID is not a draft).
 */
export async function refreshDerivedFlags(trx: Kysely<Database>, messageIds: readonly string[]): Promise<string[]> {
  if (!messageIds.length) return [];
  const rows = await sql<{ id: string }>`
    update messages m set
      seen = agg.seen, flagged = agg.flagged, answered = agg.answered, draft = agg.draft, updated_at = now()
    from (
      select message_id, bool_and(seen) as seen, bool_or(flagged) as flagged,
             bool_or(answered) as answered, bool_and(draft) as draft
      from message_locations where message_id = any(${messageIds}::uuid[]) group by message_id
    ) agg
    where m.id = agg.message_id
      and (m.seen, m.flagged, m.answered, m.draft) is distinct from (agg.seen, agg.flagged, agg.answered, agg.draft)
    returning m.id`.execute(trx);
  return rows.rows.map((r) => r.id);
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
