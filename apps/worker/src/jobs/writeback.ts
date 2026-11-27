import { applyLocalFlagChanges, sql, type Database, type Kysely, type WritableFlag } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import type { MailboxAccount } from "../mailbox/account.js";
import type { ClaimedJob } from "./queue.js";

// IMAP write-back of the user's flag changes (TASK-013-1, ADR-030). The job carries no data: it writes every pending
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
  const done = async (list: Op[]) => {
    // Only rows unchanged since they were read: a newer change of the same flag waits for the next job.
    for (const o of list) {
      await db.deleteFrom("pending_flag_ops").where("folder_id", "=", o.folder_id).where("uid", "=", o.uid).where("flag", "=", o.flag).where("value", "=", o.value).where(sql<boolean>`created_at = ${o.version}::timestamptz`).execute();
    }
  };
  const byFolder = new Map<string, Op[]>();
  for (const o of ops) byFolder.set(o.folder_id, [...(byFolder.get(o.folder_id) ?? []), o]);
  for (const list of byFolder.values()) {
    const first = list[0]!;
    if (first.missing_since !== null || !first.selectable || first.uidvalidity === null) {
      // The folder is going away (discovery purges it with its locations): nothing to write.
      await done(list);
      result.dropped += list.length;
      continue;
    }
    const lock = await client.getMailboxLock(first.path);
    try {
      const box = client.mailbox;
      if (!box || box.uidValidity?.toString() !== first.uidvalidity) {
        // Another UIDVALIDITY: these UIDs mean other messages now. The sync resets the folder; drop the changes.
        await done(list);
        result.dropped += list.length;
        continue;
      }
      for (const flag of ["\\Seen", "\\Flagged"] as const) {
        for (const value of [true, false]) {
          const part = list.filter((o) => o.flag === flag && o.value === value);
          if (!part.length) continue;
          const uids = part.map((o) => o.uid).join(",");
          const ok = value ? await client.messageFlagsAdd(uids, [flag], { uid: true }) : await client.messageFlagsRemove(uids, [flag], { uid: true });
          // imapflow answers false on NO/BAD: a failure, retried with backoff (and reverted after the last attempt).
          if (!ok) throw new Error("STORE refused");
          await done(part);
          result.stored += part.length;
        }
      }
    } finally {
      lock.release();
    }
  }
  return result;
}

/**
 * After the last attempt failed: the server keeps its state, so the cache goes back to it. Every pending change of the
 * mailbox is set back to its `previous` value (thread aggregates and change records follow), and the folders do one
 * full flag diff on their next pass (HIGHESTMODSEQ forgotten), so anything else that changed on the server is read too.
 */
export async function revertPendingFlags(db: Kysely<Database>, tenantId: string, mailboxId: string): Promise<number> {
  return db.transaction().execute((trx) => revertPendingFlagsIn(trx, tenantId, mailboxId));
}

/** `revertPendingFlags` inside the caller's transaction. */
export async function revertPendingFlagsIn(trx: Kysely<Database>, tenantId: string, mailboxId: string): Promise<number> {
  {
    const ops = await trx.selectFrom("pending_flag_ops").select(["folder_id", "uid", "flag", "previous"]).where("tenant_id", "=", tenantId).where("mailbox_id", "=", mailboxId).execute();
    if (!ops.length) return 0;
    const res = await applyLocalFlagChanges(
      trx,
      tenantId,
      ops.map((o) => ({ folderId: o.folder_id, uid: String(o.uid), flag: o.flag, value: o.previous })),
      { pending: false },
    );
    // Rows whose location already had the previous value (nothing to change) are removed too.
    await trx.deleteFrom("pending_flag_ops").where("tenant_id", "=", tenantId).where("mailbox_id", "=", mailboxId).execute();
    await trx
      .updateTable("folders")
      .set({ highestmodseq: null, updated_at: sql<Date>`now()` })
      .where("id", "in", [...new Set(ops.map((o) => o.folder_id))])
      .execute();
    return res.applied.length;
  }
}
