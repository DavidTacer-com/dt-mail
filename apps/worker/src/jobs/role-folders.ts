import { lockMailboxFolders, sql, type Database, type FolderSpecialUse, type Kysely, type MailboxRef } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { noteCreatedFolder } from "./targets.js";

// Missing role folders (ADR-047): the api created a Trash, Archive or Junk row the server does not have yet
// (`folders.server_create = 'pending'`) and moved messages into it locally. Before the move write-back sends a MOVE, the
// worker creates those folders on the server: under the server's personal namespace, with SPECIAL-USE on CREATE when the
// server has CREATE-SPECIAL-USE (RFC 6154), ALREADYEXISTS counted as success. A CREATE the server refuses marks the row
// `refused`: the moves into it are then unwritable and go back (moves.ts), the messages never left their folder on the
// server, and the api answers the next action with a specific error.

const USE_ATTR: Partial<Record<FolderSpecialUse, string>> = { trash: "\\Trash", archive: "\\Archive", junk: "\\Junk" };

/** Counts only: the job's result is logged, folder names are not (DEVELOPMENT-RULES §17). */
export interface RoleFolderResult {
  /** CREATE answered OK. */
  created: number;
  /** ALREADYEXISTS: the folder was there, our row is it now. */
  existing: number;
  refused: number;
}

/** A NO or BAD answer of the server to our command (not a dropped connection). */
const refusedBy = (error: unknown): boolean => {
  const status = (error as { responseStatus?: unknown } | null)?.responseStatus;
  return status === "NO" || status === "BAD";
};

/** The response code of a tagged NO/BAD (`[ALREADYEXISTS]`, `[USEATTR]`), upper case, or null. */
function responseCode(error: unknown): string | null {
  // imapflow's own commands leave it in `serverResponseCode` (and replace `response` by its text); a raw `exec` does not.
  const e = error as { serverResponseCode?: unknown; response?: { attributes?: { section?: { value?: unknown }[] }[] } } | null;
  const v = e?.serverResponseCode ?? (typeof e?.response === "object" ? e.response?.attributes?.[0]?.section?.[0]?.value : undefined);
  return typeof v === "string" ? v.toUpperCase().trim() : null;
}

/**
 * `CREATE path (USE (\Trash))` (RFC 6154 CREATE-SPECIAL-USE). imapflow's `mailboxCreate` cannot pass USE, so the command
 * goes through its `exec` (the same call `mailboxCreate` makes). `created: false` on ALREADYEXISTS; throws otherwise.
 */
async function createSpecialUse(client: ImapFlow, path: string, attr: string): Promise<{ created: boolean }> {
  const exec = (client as unknown as { exec(cmd: string, attrs: unknown[]): Promise<{ next(): void }> }).exec.bind(client);
  try {
    const res = await exec("CREATE", [{ type: "ATOM", value: path }, [{ type: "ATOM", value: "USE" }, [{ type: "ATOM", value: attr }]]]);
    res.next();
    noteCreatedFolder(client, path);
    await client.mailboxSubscribe(path).catch(() => undefined);
    return { created: true };
  } catch (error) {
    if (responseCode(error) === "ALREADYEXISTS") return { created: false };
    throw error;
  }
}

/**
 * Creates the folder on the server: with USE when the server supports it (a USEATTR refusal falls back to a plain
 * CREATE: the server may not allow that role on a new folder, the name still gives it), else `mailboxCreate`, which
 * imapflow already answers `created: false` on ALREADYEXISTS.
 */
export async function createRoleFolder(client: ImapFlow, path: string, role: FolderSpecialUse | null): Promise<{ path: string; created: boolean }> {
  const attr = role ? USE_ATTR[role] : undefined;
  if (attr && client.capabilities.has("CREATE-SPECIAL-USE")) {
    try {
      return { path, ...(await createSpecialUse(client, path, attr)) };
    } catch (error) {
      if (!(refusedBy(error) && responseCode(error) === "USEATTR")) throw error;
    }
  }
  const made = await client.mailboxCreate(path);
  return { path: made.path, created: made.created };
}

/** The server path for our row's name: under the personal namespace prefix (`INBOX.` on some servers). */
export function serverPath(client: Pick<ImapFlow, "namespace">, name: string): string {
  const prefix = client.namespace?.prefix ?? "";
  return prefix && !name.startsWith(prefix) ? `${prefix}${name}` : name;
}

/**
 * Creates every pending role folder of the mailbox on the server (moves.ts calls it before it loads the moves). Throws
 * when the connection fails (the job retries); a refusal of the server is recorded, not thrown. Logs no folder names.
 */
export async function createPendingFolders(db: Kysely<Database>, client: ImapFlow, mailbox: MailboxRef, log?: (e: Record<string, unknown>) => void): Promise<RoleFolderResult> {
  const result: RoleFolderResult = { created: 0, existing: 0, refused: 0 };
  const rows = await db
    .selectFrom("folders")
    .select(["id", "path", "special_use"])
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where("server_create", "=", "pending")
    .execute();
  for (const row of rows) {
    const role = row.special_use;
    const wanted = serverPath(client, row.path);
    let made: { path: string; created: boolean };
    let uidvalidity: string | null = null;
    try {
      made = await createRoleFolder(client, wanted, role);
      // The new folder's UIDVALIDITY, so the MOVE's COPYUID maps onto it (moves.ts checks the target's).
      const status = await client.status(made.path, { uidValidity: true });
      uidvalidity = status ? (status.uidValidity?.toString() ?? null) : null;
    } catch (error) {
      if (!client.usable || !refusedBy(error)) throw error;
      await markRefused(db, mailbox, row.id);
      result.refused++;
      log?.({ msg: "role folder refused", mailboxId: mailbox.mailboxId, role, code: responseCode(error) ?? "none" });
      continue;
    }
    const delimiter = client.namespace?.delimiter || null;
    const prefix = client.namespace?.prefix ?? "";
    const parent = prefix ? prefix.replace(/[^A-Za-z0-9]$/, "") || null : null;
    const name = delimiter && made.path.includes(delimiter) ? made.path.slice(made.path.lastIndexOf(delimiter) + 1) : made.path;
    const settled = await db.transaction().execute(async (trx) => {
      await lockMailboxFolders(trx, mailbox.mailboxId);
      // Another row already has the server's path (discovered meanwhile under the prefixed name): ours cannot be it.
      const clash = await trx.selectFrom("folders").select("id").where("mailbox_id", "=", mailbox.mailboxId).where("path", "=", made.path).where("id", "!=", row.id).executeTakeFirst();
      if (clash) return false;
      const res = await trx
        .updateTable("folders")
        .set({ path: made.path, name, parent_path: parent, delimiter, uidvalidity, server_create: null, server_create_at: null, updated_at: sql<Date>`now()` })
        .where("id", "=", row.id)
        .where("server_create", "=", "pending")
        .executeTakeFirst();
      return res.numUpdatedRows > 0n;
    });
    if (!settled) {
      await markRefused(db, mailbox, row.id);
      result.refused++;
      log?.({ msg: "role folder refused", mailboxId: mailbox.mailboxId, role, code: "path_taken" });
      continue;
    }
    if (made.created) result.created++;
    else result.existing++;
    log?.({ msg: made.created ? "role folder created" : "role folder existed", mailboxId: mailbox.mailboxId, role });
  }
  return result;
}

async function markRefused(db: Kysely<Database>, mailbox: MailboxRef, folderId: string): Promise<void> {
  await db
    .updateTable("folders")
    .set({ server_create: "refused", server_create_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
    .where("id", "=", folderId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where("server_create", "=", "pending")
    .execute();
}
