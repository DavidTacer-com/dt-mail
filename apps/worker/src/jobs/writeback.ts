import { applyLocalFlagChanges, deletePending, isLocalUid, lockThreads, sql, type Database, type Kysely, type WritableFlag } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import type { MailboxAccount } from "../mailbox/account.js";
import type { ClaimedJob } from "./queue.js";

// IMAP write-back of the user's flag changes (TASK-013-1, ADR-031). The job carries no data: it writes every pending
// flag change of its mailbox (`pending_flag_ops`), so many clicks become a few STOREs. A change made while the job runs
// stays pending for the next job (the row's `created_at` is compared). Runs under the mailbox's lock (sync runner).

export const WRITEBACK_FLAGS = "writeback.flags";

export interface WritebackResult {
  stored: number;
  dropped: number;
}

interface Op {
  folder_id: string;
  uid: string;
  flag: WritableFlag;
  value: boolean;
  /** Exact (microseconds) as text: a JS Date would lose them and never match again. */
  version: string;
  path: string;
  uidvalidity: string | null;
  selectable: boolean;
  missing_since: Date | null;
}

/** UIDs per STORE command: keeps one command line bounded however many messages one action touched. */
export const STORE_CHUNK = 1000;

export async function runFlagWriteback(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: ClaimedJob): Promise<WritebackResult> {
  void job;
  const ops: Op[] = await db
    .selectFrom("pending_flag_ops as p")
    .innerJoin("folders as f", "f.id", "p.folder_id")
    .select(["p.folder_id", "p.uid", "p.flag", "p.value", sql<string>`p.created_at::text`.as("version"), "f.path", "f.uidvalidity", "f.selectable", "f.missing_since"])
    .where("p.tenant_id", "=", account.tenantId)
    .where("p.mailbox_id", "=", account.mailboxId)
    .orderBy("p.seq")
    .execute();
  const result: WritebackResult = { stored: 0, dropped: 0 };
  // A change on a moved message whose move is not on the server yet (placeholder UID) waits: the move job gives the
  // location its real UID and queues this job again (TASK-013-2).
  for (let i = ops.length - 1; i >= 0; i--) if (isLocalUid(ops[i]!.uid)) ops.splice(i, 1);
  const done = async (list: Op[]) => {
    // Only rows unchanged since they were read: a newer change of the same flag waits for the next job. One statement
    // per STORE chunk (TASK-045: "mark all as read" leaves thousands of rows; one delete each took seconds).
    if (!list.length) return;
    await sql`delete from pending_flag_ops p
      using unnest(${list.map((o) => o.folder_id)}::uuid[], ${list.map((o) => o.uid)}::bigint[], ${list.map((o) => o.flag)}::text[],
                   ${list.map((o) => o.value)}::boolean[], ${list.map((o) => o.version)}::timestamptz[]) as v(folder_id, uid, flag, value, version)
      where p.folder_id = v.folder_id and p.uid = v.uid and p.flag = v.flag and p.value = v.value and p.created_at = v.version`.execute(db);
  };
  const byFolder = new Map<string, Op[]>();
  for (const o of ops) {
    const list = byFolder.get(o.folder_id);
    if (list) list.push(o);
    else byFolder.set(o.folder_id, [o]);
  }
  // One folder that fails does not hold back the others (review round 1); the job fails at the end and retries the rest.
  let failure: unknown = null;
  for (const [folderId, list] of byFolder) {
    const first = list[0]!;
    if (first.missing_since !== null || !first.selectable || first.uidvalidity === null) {
      // Nothing can be written there: the cache goes back to what the server had (review round 1: dropping the rows
      // left the local value standing).
      result.dropped += await revertPendingFlags(db, account.tenantId, account.mailboxId, [folderId]);
      continue;
    }
    try {
      const lock = await client.getMailboxLock(first.path);
      try {
        const box = client.mailbox;
        if (!box || box.uidValidity?.toString() !== first.uidvalidity) {
          // Another UIDVALIDITY: these UIDs mean other messages now. Revert; the sync resets the folder.
          result.dropped += await revertPendingFlags(db, account.tenantId, account.mailboxId, [folderId]);
          continue;
        }
        for (const flag of ["\\Seen", "\\Flagged"] as const) {
          for (const value of [true, false]) {
            const part = list.filter((o) => o.flag === flag && o.value === value);
            for (let i = 0; i < part.length; i += STORE_CHUNK) {
              const chunk = part.slice(i, i + STORE_CHUNK);
              const uids = chunk.map((o) => Number(o.uid));
              const ok = value ? await client.messageFlagsAdd(uids, [flag], { uid: true }) : await client.messageFlagsRemove(uids, [flag], { uid: true });
              // imapflow answers false on NO/BAD: a failure, retried with backoff (and reverted after the last attempt).
              if (!ok) throw new Error("STORE refused");
              await done(chunk);
              result.stored += chunk.length;
            }
          }
        }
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

/**
 * After the last attempt failed: the server keeps its state, so the cache goes back to it. Every pending change of the
 * mailbox (or of the given folders) is set back to its `previous` value (thread aggregates and change records follow),
 * and those folders do one full flag diff on their next pass, so anything else that changed on the server is read too.
 */
export async function revertPendingFlags(db: Kysely<Database>, tenantId: string, mailboxId: string, folderIds?: string[]): Promise<number> {
  return db.transaction().execute(async (trx) => {
    // The thread lock first: an action of the API (which takes it before it upserts a pending row) either committed
    // before this read, or waits and finds no rows to keep (review round 1: rows read without it could be deleted
    // after a newer change replaced them).
    await lockThreads(trx, mailboxId);
    let q = trx.selectFrom("pending_flag_ops").select(["folder_id", "uid", "flag", "previous"]).where("tenant_id", "=", tenantId).where("mailbox_id", "=", mailboxId);
    if (folderIds) q = q.where("folder_id", "in", folderIds);
    const ops = await q.forUpdate().execute();
    if (!ops.length) return 0;
    await applyLocalFlagChanges(
      trx,
      tenantId,
      ops.map((o) => ({ folderId: o.folder_id, uid: String(o.uid), flag: o.flag, value: o.previous })),
      { pending: false },
    );
    // Rows whose location already had the previous value (nothing to change) are removed too: exactly the rows read.
    await deletePending(trx, ops.map((o) => ({ folderId: o.folder_id, uid: String(o.uid), flag: o.flag })));
    await trx
      .updateTable("folders")
      .set({ full_diff_requested_at: sql<Date>`clock_timestamp()`, updated_at: sql<Date>`now()` })
      .where("id", "in", [...new Set(ops.map((o) => o.folder_id))])
      .execute();
    return ops.length;
  });
}
