import { disableFolderRules, foldersChangedSince, sql, type Kysely, type Database, type Folder } from "@dt-mail/db";
import { recordMailChanges } from "../changes.js";
import { detachFolders } from "../envelopes/store.js";
import { threadsOfFolders } from "../threads/assign.js";
import { IncompleteFolderListError, type ServerFolder } from "./discover.js";

import type { MailboxRef } from "@dt-mail/db";
export type { MailboxRef };

export interface FolderSyncResult {
  added: number;
  updated: number;
  /** Not listed this time, kept (marked `missing_since`) until the grace period has passed. */
  missing: number;
  /** Rows purged: missing in an earlier answer and still missing after the grace period. */
  removed: number;
  unchanged: number;
  /** The answer was read before the api changed the mailbox's folders (TASK-067): nothing was saved. */
  stale?: true;
}

export interface SaveOptions {
  /** Clock of this run (tests). */
  now?: Date;
  /** A folder must be missing this long before its row is purged (default 10 minutes). */
  purgeAfterMs?: number;
  /**
   * Database time taken right before the LIST (TASK-067). When the api created, renamed or deleted a folder of the
   * mailbox since, the answer is dropped: it could list a renamed folder under its old name or a deleted one again.
   */
  listedAt?: Date;
}

export const DEFAULT_PURGE_AFTER_MS = 10 * 60_000;

type ListedColumns = Pick<
  Folder,
  | "path"
  | "name"
  | "parent_path"
  | "delimiter"
  | "special_use"
  | "special_use_source"
  | "special_use_secondary"
  | "subscribed"
  | "selectable"
  | "missing_since"
  | "server_create"
  | "server_create_at"
>;

function columnsOf(f: ServerFolder): ListedColumns {
  return {
    path: f.path,
    name: f.name,
    parent_path: f.parentPath,
    delimiter: f.delimiter,
    special_use: f.specialUse,
    special_use_source: f.specialUseSource,
    special_use_secondary: f.specialUseSecondary,
    subscribed: f.subscribed,
    selectable: f.selectable,
    missing_since: null,
    // Listed: on the server, whatever the app had marked (ADR-044).
    server_create: null,
    server_create_at: null,
  };
}

function sameListing(row: ListedColumns, next: ListedColumns): boolean {
  return (Object.keys(next) as (keyof ListedColumns)[]).every((k) => row[k] === next[k]);
}

/**
 * Makes the `folders` rows of one mailbox follow the server's folder list, in one transaction.
 *
 * Only the LIST columns are written; sync state (`uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`) is
 * never touched here. A folder missing from the answer is not deleted at once: it is marked `missing_since` (and
 * loses its role), and purged only when a later run still misses it after `purgeAfterMs`. One short or broken LIST
 * answer therefore never drops cached data (and, from TASK-009, the messages hanging off the rows); a folder that
 * comes back keeps its row and sync state. The cache still follows the server (ADR-002), only later.
 * Concurrent runs for the same mailbox are serialised by a transaction advisory lock.
 */
export async function saveFolders(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folders: readonly ServerFolder[],
  options: SaveOptions = {},
): Promise<FolderSyncResult> {
  // Second guard after mapFolderList: a list without INBOX is not an answer to act on at all.
  if (!folders.some((f) => f.specialUse === "inbox")) throw new IncompleteFolderListError("no INBOX");
  const now = options.now ?? new Date();
  const purgeBefore = new Date(now.getTime() - (options.purgeAfterMs ?? DEFAULT_PURGE_AFTER_MS));

  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`folders:${mailbox.mailboxId}`}, 0))`.execute(trx);
    if (options.listedAt && (await foldersChangedSince(trx, mailbox.mailboxId, options.listedAt))) {
      return { added: 0, updated: 0, missing: 0, removed: 0, unchanged: 0, stale: true as const };
    }

    const existing = await trx
      .selectFrom("folders")
      .select([
        "id",
        "path",
        "name",
        "parent_path",
        "delimiter",
        "special_use",
        "special_use_source",
        "special_use_secondary",
        "subscribed",
        "selectable",
        "missing_since",
        "server_create",
        "server_create_at",
      ])
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .execute();
    const byPath = new Map(existing.map((row) => [row.path, row]));
    const listed = new Map(folders.map((f) => [f.path, columnsOf(f)]));
    const result: FolderSyncResult = { added: 0, updated: 0, missing: 0, removed: 0, unchanged: 0 };

    // A role folder the app created that the worker has not created on the server yet is not missing (ADR-044).
    const absent = existing.filter((row) => !listed.has(row.path) && row.server_create !== "pending");
    const purge = absent.filter((row) => row.missing_since !== null && row.missing_since <= purgeBefore).map((r) => r.id);
    const newlyMissing = absent.filter((row) => row.missing_since === null).map((r) => r.id);
    result.removed = purge.length;
    result.missing = absent.length - purge.length;
    // Rules that move mail into a folder deleted on the server (another client) are turned off (TASK-067).
    await disableFolderRules(trx, purge);
    // Locations go with the folder; messages left without any location go too; the others get their flags recomputed.
    const changes = await detachFolders(trx, mailbox, purge, "folders");
    const labelUpserts: string[] = [...newlyMissing];
    // Thread folder lists leave out missing folders: threads in folders that go missing or come back change too.
    const comeBack = existing.filter((row) => row.missing_since !== null && listed.has(row.path)).map((r) => r.id);
    const shifted = await threadsOfFolders(trx, mailbox, [...newlyMissing, ...comeBack]);
    if (newlyMissing.length) {
      await trx
        .updateTable("folders")
        .set({ missing_since: now, special_use: null, special_use_source: null, special_use_secondary: false, updated_at: sql<Date>`now()` })
        .where("id", "in", newlyMissing)
        .execute();
    }

    // A role can move from one folder to another (the user picked another Sent folder; main and secondary Sent swap,
    // ADR-075). Clear moving roles first,
    // so the one-role-per-mailbox index never sees two holders inside the transaction, whatever the write order.
    // A pending role folder whose role the server now gives another folder yields it (the worker still creates it, as
    // an ordinary folder, so the moves into it hold).
    const claimed = new Set([...listed.values()].map((f) => f.special_use).filter((r) => r !== null));
    const roleMoves = existing
      .filter(
        (row) =>
          row.special_use !== null &&
          (listed.has(row.path)
            ? listed.get(row.path)!.special_use !== row.special_use || listed.get(row.path)!.special_use_secondary !== row.special_use_secondary
            : row.server_create === "pending" && claimed.has(row.special_use)),
      )
      .map((row) => row.id);
    if (roleMoves.length) {
      await trx.updateTable("folders").set({ special_use: null, special_use_source: null, special_use_secondary: false }).where("id", "in", roleMoves).execute();
    }

    const inserts = [];
    for (const [path, next] of listed) {
      const row = byPath.get(path);
      if (!row) {
        inserts.push({ ...next, tenant_id: mailbox.tenantId, mailbox_id: mailbox.mailboxId });
        result.added++;
      } else if (!sameListing(row, next)) {
        await trx
          .updateTable("folders")
          .set({ ...next, updated_at: sql<Date>`now()` })
          .where("id", "=", row.id)
          .execute();
        labelUpserts.push(row.id);
        result.updated++;
      } else {
        result.unchanged++;
      }
    }
    if (inserts.length) {
      for (const r of await trx.insertInto("folders").values(inserts).returning("id").execute()) labelUpserts.push(r.id);
    }
    await recordMailChanges(trx, mailbox, {
      ...changes,
      // A thread both upserted here and deleted by the purge ends deleted (deletes are recorded after upserts).
      threadUpserts: [...(changes.threadUpserts ?? []), ...shifted],
      labelUpserts,
      labelDeletes: purge,
    });
    return result;
  });
}
