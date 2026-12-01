import { sql, type Kysely } from "kysely";
import { recordChanges } from "./changes.js";
import type { Database } from "./schema.js";

// Deleting a mailbox's cached data (TASK-023-2, ADR-046): everything the app stored for one mailbox row, in short
// transactions, so a mailbox of tens of thousands of messages never holds a table lock or a long statement. The IMAP
// server is never contacted. Used by the worker for removed mailboxes (the row goes at the end) and for paused
// attachments after 7 days (TASK-023-3: the row, its credential and server stay).

/** Rows deleted per statement and transaction. Each deleted message fires its foreign-key actions (locations, body,
 * attachments, draft links, pending moves): 500 keep a statement in the tens of milliseconds. */
export const PURGE_BATCH = 500;

export interface PurgeCounts {
  messages: number;
  threads: number;
  folders: number;
  drafts: number;
  jobs: number;
  changes: number;
}

export interface PurgeOptions {
  /**
   * Keep the mailbox row, its credential and its server (TASK-023-3, a paused attachment); default false = remove them
   * too. Every batch then requires the row to be still `auth_failed`: a new password typed meanwhile (`PATCH`, which
   * locks the row) stops the purge, and the sync takes over. Before the first batch the folders' sync state is reset and
   * `cache_purged_at` set, so a purge stopped halfway leaves folders the sync reads again from the start (messages that
   * are still there are matched, missing ones fetched again).
   */
  keepMailbox?: boolean;
  batch?: number;
}

/**
 * Deletes the mailbox's cache: mail jobs and send requests, pending write-backs, messages (locations, bodies, attachment
 * rows cascade), threads (with their refs), folders, drafts, the sync lease and every change record of those entities.
 * Without `keepMailbox` the row goes last with its credential and its manual server (if no other row uses it), and a
 * `mailbox` delete record tells the owner's clients. Batched; safe to run again after a crash or by two workers at once
 * (each batch locks the mailbox row with SKIP LOCKED: a second runner skips a batch instead of waiting). Returns counts
 * (ids and numbers only; never logged with content). Null when the row is gone or locked by another purge right now.
 */
export async function purgeMailboxData(db: Kysely<Database>, mailboxId: string, options: PurgeOptions = {}): Promise<PurgeCounts | null> {
  const batch = options.batch ?? PURGE_BATCH;
  const counts: PurgeCounts = { messages: 0, threads: 0, folders: 0, drafts: 0, jobs: 0, changes: 0 };
  /** One batch: the mailbox row locked (or skipped), `fn` returns how many rows it removed. */
  const step = async (fn: (trx: Kysely<Database>, mb: { tenant_id: string; user_id: string }) => Promise<number>): Promise<number | null> =>
    db.transaction().execute(async (trx) => {
      const mb = await trx.selectFrom("mailboxes").select(["tenant_id", "user_id", "status", "sign_in"]).where("id", "=", mailboxId).forUpdate().skipLocked().executeTakeFirst();
      if (!mb) return null;
      // A sign-in identity's cache is never purged (ADR-052), also when it became one during the purge (a switch).
      if (options.keepMailbox && (mb.status !== "auth_failed" || mb.sign_in)) return null;
      return fn(trx, mb);
    });
  /** Repeats `fn` until a batch removes fewer than `batch` rows. */
  const drain = async (fn: (trx: Kysely<Database>, mb: { tenant_id: string; user_id: string }) => Promise<number>): Promise<boolean> => {
    for (;;) {
      const n = await step(fn);
      if (n === null) return false;
      if (n < batch) return true;
    }
  };
  const dropChanges = async (trx: Kysely<Database>, userId: string, ids: string[]) => {
    if (!ids.length) return 0;
    const res = await trx.deleteFrom("changes").where("user_id", "=", userId).where(sql<boolean>`entity_id = any(${ids}::uuid[])`).executeTakeFirst();
    return Number(res.numDeletedRows);
  };

  const prepared = !options.keepMailbox
    ? true
    : (await step(async (trx) => {
        await trx
          .updateTable("folders")
          .set({ uidvalidity: null, uidnext: null, highestmodseq: null, initial_sync_floor: null, initial_synced_at: null, last_synced_at: null, full_diff_requested_at: null, updated_at: sql<Date>`now()` })
          .where("mailbox_id", "=", mailboxId)
          .execute();
        await trx.updateTable("mailboxes").set({ cache_purged_at: sql<Date>`coalesce(cache_purged_at, now())` }).where("id", "=", mailboxId).execute();
        return 1;
      })) !== null;
  // Write-backs and sends first: nothing may act on the mailbox's data while it goes (the worker no longer owns it).
  const ok =
    prepared &&
    (await drain(async (trx) => {
      const sent = await trx.deleteFrom("outbox").where("mailbox_id", "=", mailboxId).executeTakeFirst();
      const jobs = await sql`delete from mail_jobs where id in (select id from mail_jobs where mailbox_id = ${mailboxId} limit ${batch})`.execute(trx);
      counts.jobs += Number(jobs.numAffectedRows ?? 0);
      await trx.deleteFrom("pending_flag_ops").where("mailbox_id", "=", mailboxId).execute();
      await trx.deleteFrom("pending_moves").where("mailbox_id", "=", mailboxId).execute();
      await trx.deleteFrom("pending_expunges").where("mailbox_id", "=", mailboxId).execute();
      return Number(jobs.numAffectedRows ?? 0) + Number(sent.numDeletedRows);
    })) &&
    (await drain(async (trx, mb) => {
      const rows = await sql<{ id: string }>`
        delete from messages where id in (select id from messages where mailbox_id = ${mailboxId} limit ${batch}) returning id`.execute(trx);
      counts.messages += rows.rows.length;
      counts.changes += await dropChanges(trx, mb.user_id, rows.rows.map((r) => r.id));
      return rows.rows.length;
    })) &&
    (await drain(async (trx, mb) => {
      // AI summaries of these threads (TASK-028b) go first, explicitly (the thread FK would cascade them too).
      await trx.deleteFrom("ai_summaries").where("mailbox_id", "=", mailboxId).execute();
      const rows = await sql<{ id: string }>`
        delete from threads where id in (select id from threads where mailbox_id = ${mailboxId} limit ${batch}) returning id`.execute(trx);
      counts.threads += rows.rows.length;
      counts.changes += await dropChanges(trx, mb.user_id, rows.rows.map((r) => r.id));
      return rows.rows.length;
    })) &&
    (await drain(async (trx, mb) => {
      // Locations of a folder are gone with their messages; folders are few.
      const rows = await sql<{ id: string }>`
        delete from folders where id in (select id from folders where mailbox_id = ${mailboxId} limit ${batch}) returning id`.execute(trx);
      counts.folders += rows.rows.length;
      counts.changes += await dropChanges(trx, mb.user_id, rows.rows.map((r) => r.id));
      return rows.rows.length;
    })) &&
    (await drain(async (trx) => {
      const rows = await sql`delete from drafts where id in (select id from drafts where mailbox_id = ${mailboxId} limit ${batch})`.execute(trx);
      counts.drafts += Number(rows.numAffectedRows ?? 0);
      return Number(rows.numAffectedRows ?? 0);
    }));
  if (!ok) return null;

  const done = await step(async (trx, mb) => {
    await trx.deleteFrom("mailbox_leases").where("mailbox_id", "=", mailboxId).execute();
    if (options.keepMailbox) return 1;
    const row = await trx.selectFrom("mailboxes").select(["credential_id", "mail_server_id", "is_primary", "sign_in"]).where("id", "=", mailboxId).executeTakeFirstOrThrow();
    // A sign-in identity is never removed (ADR-037, ADR-052): the api refuses the primary and clears `sign_in` when it
    // removes an earlier primary; this is the last guard.
    if (row.is_primary || row.sign_in) throw new Error("refusing to remove a primary or sign-in mailbox");
    // The mailbox's own change records go; one delete record stays for its clients.
    counts.changes += await dropChanges(trx, mb.user_id, [mailboxId]);
    await trx.deleteFrom("mailboxes").where("id", "=", mailboxId).execute();
    if (row.credential_id) await trx.deleteFrom("credentials").where("id", "=", row.credential_id).execute();
    // A manual server belongs to this one mailbox (TASK-007b); a preconfigured one is shared and stays.
    await sql`delete from mail_servers s where s.id = ${row.mail_server_id} and s.kind = 'manual'
      and not exists (select 1 from mailboxes m where m.mail_server_id = s.id)`.execute(trx);
    await recordChanges(trx, [{ tenantId: mb.tenant_id, userId: mb.user_id, entity: "mailbox", entityId: mailboxId, op: "delete" }]);
    return 1;
  });
  return done === null ? null : counts;
}
