import { WRITEBACK_EXPUNGE, sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import type { MailboxAccount } from "../mailbox/account.js";
import type { ClaimedJob } from "./queue.js";
import { STORE_CHUNK } from "./writeback.js";

// IMAP write-back of "delete forever" (TASK-023-1, ADR-042). The job carries no data: it expunges every pending row of
// its mailbox (`pending_expunges`), folder by folder: `UID STORE +FLAGS (\Deleted)` then `UID EXPUNGE <uids>` (UIDPLUS).
// Without UIDPLUS the only way is a plain `EXPUNGE`, which also removes every other message of that folder that some
// client marked \Deleted and did not expunge yet; this is accepted for Trash only (the rows come from Trash) and counted
// as `plain` in the result. Runs under the mailbox's lock (sync runner). The local rows are already gone (the api).

export { WRITEBACK_EXPUNGE };

export interface ExpungeWritebackResult {
  expunged: number;
  /** Rows dropped unwritten: folder gone, not selectable, or reset (the UIDs name other messages now). */
  dropped: number;
  /** Folders expunged with a plain EXPUNGE (server without UIDPLUS). */
  plain: number;
}

interface Row {
  folder_id: string;
  uid: string;
  uidvalidity: string;
  path: string;
  now: string | null;
  ok: boolean;
}

export async function runExpungeWriteback(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: ClaimedJob): Promise<ExpungeWritebackResult> {
  void job;
  const rows: Row[] = await db
    .selectFrom("pending_expunges as p")
    .innerJoin("folders as f", "f.id", "p.folder_id")
    .select(["p.folder_id", "p.uid", "p.uidvalidity", "f.path", "f.uidvalidity as now", sql<boolean>`(f.selectable and f.missing_since is null)`.as("ok")])
    .where("p.tenant_id", "=", account.tenantId)
    .where("p.mailbox_id", "=", account.mailboxId)
    .orderBy("p.seq")
    .execute();
  const result: ExpungeWritebackResult = { expunged: 0, dropped: 0, plain: 0 };
  const byFolder = new Map<string, Row[]>();
  for (const r of rows) byFolder.set(r.folder_id, [...(byFolder.get(r.folder_id) ?? []), r]);
  const forget = async (folderId: string, uids: string[]) => {
    for (let i = 0; i < uids.length; i += STORE_CHUNK) {
      await db.deleteFrom("pending_expunges").where("folder_id", "=", folderId).where(sql<boolean>`uid = any(${uids.slice(i, i + STORE_CHUNK)}::bigint[])`).execute();
    }
  };
  // One folder that fails does not hold back the others; the job fails at the end and retries the rest.
  let failure: unknown = null;
  for (const [folderId, list] of byFolder) {
    // Rows of an older UIDVALIDITY name other messages now: never sent.
    const stale = list.filter((r) => !r.ok || r.now !== r.uidvalidity);
    if (stale.length) {
      await forget(folderId, stale.map((r) => r.uid));
      result.dropped += stale.length;
    }
    const live = list.filter((r) => !stale.includes(r));
    if (!live.length) continue;
    try {
      const lock = await client.getMailboxLock(live[0]!.path);
      try {
        if (client.mailbox === false || client.mailbox?.uidValidity?.toString() !== live[0]!.uidvalidity) {
          await forget(folderId, live.map((r) => r.uid));
          result.dropped += live.length;
          continue;
        }
        const uidplus = client.capabilities.has("UIDPLUS");
        for (let i = 0; i < live.length; i += STORE_CHUNK) {
          const chunk = live.slice(i, i + STORE_CHUNK).map((r) => r.uid);
          // imapflow: STORE +FLAGS (\Deleted), then UID EXPUNGE with UIDPLUS, else EXPUNGE; false = refused.
          if (!(await client.messageDelete(chunk.join(","), { uid: true }))) throw new Error("EXPUNGE refused");
          await forget(folderId, chunk);
          result.expunged += chunk.length;
        }
        if (!uidplus) result.plain++;
      } finally {
        lock.release();
      }
    } catch (error) {
      if (!client.usable) throw error;
      failure ??= error;
    }
  }
  if (failure) throw failure;
  return result;
}
