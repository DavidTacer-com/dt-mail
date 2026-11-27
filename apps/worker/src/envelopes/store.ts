import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { MailboxRef } from "../folders/store.js";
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

/** Messages of the mailbox that no longer have any location (their folder was purged or reset). */
export async function deleteOrphanMessages(trx: Kysely<Database>, mailbox: MailboxRef): Promise<number> {
  const res = await trx
    .deleteFrom("messages")
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("message_locations").select("uid").whereRef("message_locations.message_id", "=", "messages.id"))),
    )
    .executeTakeFirst();
  return Number(res.numDeletedRows);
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
    if (reset) {
      await trx.deleteFrom("message_locations").where("folder_id", "=", folderId).execute();
      await deleteOrphanMessages(trx, mailbox);
    }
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
    await lockFolder(trx, folder.id);
    const current = await trx.selectFrom("folders").select("uidvalidity").where("id", "=", folder.id).executeTakeFirst();
    if (!current || current.uidvalidity !== folder.uidvalidity) throw new FolderChangedError("uidvalidity changed");

    let created = 0;
    const idByKey = new Map<string, string>();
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
          })),
        )
        .execute();

      await refreshDerivedFlags(trx, [...idByKey.values()]);
    }

    await trx
      .updateTable("folders")
      .set({ initial_sync_floor: floor, last_synced_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
      .where("id", "=", folder.id)
      .execute();
    return { messages: created, locations: rows.length };
  });
}

/** `messages.seen` = seen in every location; flagged / answered / draft = in any location. */
export async function refreshDerivedFlags(trx: Kysely<Database>, messageIds: readonly string[]): Promise<void> {
  if (!messageIds.length) return;
  await sql`
    update messages m set
      seen = agg.seen, flagged = agg.flagged, answered = agg.answered, draft = agg.draft, updated_at = now()
    from (
      select message_id, bool_and(seen) as seen, bool_or(flagged) as flagged,
             bool_or(answered) as answered, bool_or(draft) as draft
      from message_locations where message_id = any(${messageIds}::uuid[]) group by message_id
    ) agg
    where m.id = agg.message_id
      and (m.seen, m.flagged, m.answered, m.draft) is distinct from (agg.seen, agg.flagged, agg.answered, agg.draft)`.execute(
    trx,
  );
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
