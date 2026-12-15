import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { connectMailbox, ImapConnectError } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { listServerFolders } from "./discover.js";
import { saveFolders, type FolderSyncResult, type SaveOptions } from "./store.js";

export interface FolderSyncDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  /** Test seam; defaults to `connectMailbox`. */
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

/**
 * Discovers the folders of one mailbox on its IMAP server and stores them. Read-only on the server.
 * Logs counts and error codes only: folder names can be personal (DEVELOPMENT-RULES §17).
 */
export async function syncFolders(deps: FolderSyncDeps, mailboxId: string, options: SaveOptions = {}): Promise<FolderSyncResult> {
  const started = Date.now();
  try {
    const account = await deps.directory.get(mailboxId);
    const client = await (deps.connect ?? connectMailbox)(account);
    // Database time before the LIST: an answer older than a folder change of the api is not saved (TASK-067).
    const { now: listedAt } = (await sql<{ now: Date }>`select now() as now`.execute(deps.db)).rows[0]!;
    let folders;
    try {
      folders = await listServerFolders(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
    const result = await saveFolders(deps.db, account, folders, { listedAt, ...options });
    deps.log({ msg: "folders synced", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "folder sync failed", mailboxId, error: describeError(error), ms: Date.now() - started });
    throw error;
  }
}

/** Error name and code only; messages from the server or the database can carry mail data. */
export function describeError(error: unknown): string {
  if (error instanceof ImapConnectError) return `${error.name}:${error.kind}${error.code ? `:${error.code}` : ""}`;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${error.name}:${code}` : error.name;
  }
  return "unknown";
}
