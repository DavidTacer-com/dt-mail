import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

// Folder management (TASK-067, ADR-084): helpers the api (create / rename / delete) and folder discovery (a folder
// deleted in another client) share.

/**
 * Turns off the rules that move mail into these folders (they go away): `enabled = false`, the folder reference stays
 * until the row is deleted (then null), so the rule shows "folder missing" until the user picks another folder. Returns
 * how many rules were turned off. A renamed folder keeps its id, so its rules are not touched.
 */
export async function disableFolderRules(trx: Kysely<Database>, folderIds: readonly string[]): Promise<number> {
  if (!folderIds.length) return 0;
  const r = await trx
    .updateTable("mail_rules")
    .set({ enabled: false, updated_at: sql<Date>`now()` })
    .where("folder_id", "in", [...folderIds])
    .where("move_to", "=", "folder")
    .where("enabled", "=", true)
    .executeTakeFirst();
  return Number(r.numUpdatedRows);
}

/** Stamps the mailbox: folder discovery drops a LIST answer read before this transaction (`folders_changed_at`). */
export async function markFoldersChanged(trx: Kysely<Database>, mailboxId: string): Promise<void> {
  await trx.updateTable("mailboxes").set({ folders_changed_at: sql<Date>`now()` }).where("id", "=", mailboxId).execute();
}

/** True when the api changed the mailbox's folders at or after `listedAt` (a database time taken before the LIST). */
export async function foldersChangedSince(trx: Kysely<Database>, mailboxId: string, listedAt: Date): Promise<boolean> {
  const row = await trx.selectFrom("mailboxes").select("folders_changed_at").where("id", "=", mailboxId).executeTakeFirst();
  return !!row?.folders_changed_at && row.folders_changed_at.getTime() >= listedAt.getTime();
}
