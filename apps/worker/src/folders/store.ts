import { sql, type Kysely, type Database, type Folder } from "@dt-mail/db";
import { IncompleteFolderListError, type ServerFolder } from "./discover.js";

export interface MailboxRef {
  tenantId: string;
  mailboxId: string;
}

export interface FolderSyncResult {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
}

type ListedColumns = Pick<
  Folder,
  "path" | "name" | "parent_path" | "delimiter" | "special_use" | "special_use_source" | "subscribed" | "selectable"
>;

function columnsOf(f: ServerFolder): ListedColumns {
  return {
    path: f.path,
    name: f.name,
    parent_path: f.parentPath,
    delimiter: f.delimiter,
    special_use: f.specialUse,
    special_use_source: f.specialUseSource,
    subscribed: f.subscribed,
    selectable: f.selectable,
  };
}

function sameListing(row: ListedColumns, next: ListedColumns): boolean {
  return (Object.keys(next) as (keyof ListedColumns)[]).every((k) => row[k] === next[k]);
}

/**
 * Makes the `folders` rows of one mailbox equal to the server's folder list, in one transaction.
 *
 * Only the LIST columns are written. Sync state (`uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`) of a
 * folder that still exists is never touched here; a folder that is gone from the server loses its row (the cache
 * follows the server, ADR-002). Concurrent runs for the same mailbox are serialised by a transaction advisory lock.
 */
export async function saveFolders(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  folders: readonly ServerFolder[],
): Promise<FolderSyncResult> {
  // Second guard after mapFolderList: an empty or INBOX-less list would delete every folder of the mailbox.
  if (!folders.some((f) => f.specialUse === "inbox")) throw new IncompleteFolderListError("no INBOX");

  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`folders:${mailbox.mailboxId}`}, 0))`.execute(trx);

    const existing = await trx
      .selectFrom("folders")
      .select(["id", "path", "name", "parent_path", "delimiter", "special_use", "special_use_source", "subscribed", "selectable"])
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .execute();
    const byPath = new Map(existing.map((row) => [row.path, row]));
    const listed = new Map(folders.map((f) => [f.path, columnsOf(f)]));

    const gone = existing.filter((row) => !listed.has(row.path)).map((row) => row.id);
    if (gone.length) await trx.deleteFrom("folders").where("id", "in", gone).execute();

    // A role can move from one folder to another (the user picked another Sent folder). Clear moving roles first,
    // so the one-role-per-mailbox index never sees two holders inside the transaction.
    const roleMoves = existing
      .filter((row) => row.special_use !== null && listed.has(row.path) && listed.get(row.path)!.special_use !== row.special_use)
      .map((row) => row.id);
    if (roleMoves.length) {
      await trx.updateTable("folders").set({ special_use: null, special_use_source: null }).where("id", "in", roleMoves).execute();
    }

    const result: FolderSyncResult = { added: 0, updated: 0, removed: gone.length, unchanged: 0 };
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
        result.updated++;
      } else {
        result.unchanged++;
      }
    }
    if (inserts.length) await trx.insertInto("folders").values(inserts).execute();
    return result;
  });
}
