import { applyLocalFlagChanges, enqueueMailJob, lockThreads, recordMailChanges, sql, type Database, type FlagChange, type Kysely, type MailboxRef } from "@dt-mail/db";
import { WRITEBACK_FLAGS } from "../jobs/writeback.js";
import type { Log } from "../worker.js";

/**
 * Wakes snoozed conversations whose time has come (TASK-059, ADR-078). Per mailbox, in one transaction under its thread
 * lock: the due threads' snooze is cleared by one UPDATE that re-checks `snoozed_until <= now()` (two workers, or a pass
 * after a restart, can never wake a thread twice: the second finds nothing), `woke_at` = the wake time puts it on top of
 * the Inbox, and a conversation still in the Inbox gets its latest message marked unread (written to IMAP by the flag
 * write-back, as "mark unread" in the app) and a reminder push. The state lives in Postgres, so a wake missed while the
 * worker was down happens on its next pass.
 */
export interface WakeResult {
  woken: number;
  notified: number;
}

/** Mailboxes per pass; each is one short transaction. */
const MAILBOXES_PER_PASS = 50;

export async function wakeDueSnoozes(db: Kysely<Database>, log: Log): Promise<WakeResult> {
  const due = await db
    .selectFrom("threads")
    .select(["tenant_id", "mailbox_id"])
    .where("snoozed_until", "<=", sql<Date>`now()`)
    .groupBy(["tenant_id", "mailbox_id"])
    .orderBy(sql`min(snoozed_until)`)
    .limit(MAILBOXES_PER_PASS)
    .execute();
  const result: WakeResult = { woken: 0, notified: 0 };
  for (const d of due) {
    const r = await wakeMailbox(db, { tenantId: d.tenant_id, mailboxId: d.mailbox_id });
    result.woken += r.woken;
    result.notified += r.notified;
    // Ids and counts only.
    if (r.woken) log({ msg: "snooze woke", mailboxId: d.mailbox_id, threads: r.woken, notified: r.notified });
  }
  return result;
}

async function wakeMailbox(db: Kysely<Database>, mailbox: MailboxRef): Promise<WakeResult> {
  return db.transaction().execute(async (trx) => {
    await lockThreads(trx, mailbox.mailboxId);
    const woke = await sql<{ id: string }>`
      update threads set woke_at = snoozed_until, snoozed_until = null, snoozed_at = null
       where tenant_id = ${mailbox.tenantId} and mailbox_id = ${mailbox.mailboxId} and snoozed_until <= now()
      returning id`.execute(trx);
    const ids = woke.rows.map((r) => r.id);
    if (!ids.length) return { woken: 0, notified: 0 };
    // Back in the Inbox only where the conversation still is in the Inbox (another client may have moved it meanwhile:
    // then the snooze just ends). There the latest message that is not a draft becomes unread, every copy of it (Gmail).
    const latest = await sql<{ thread_id: string; message_id: string }>`
      select distinct on (m.thread_id) m.thread_id, m.id as message_id
        from messages m
       where m.tenant_id = ${mailbox.tenantId} and m.mailbox_id = ${mailbox.mailboxId} and m.thread_id = any(${ids}::uuid[]) and not m.draft
         and exists (
           select 1 from messages i join message_locations l on l.message_id = i.id join folders f on f.id = l.folder_id
            where i.thread_id = m.thread_id and i.mailbox_id = m.mailbox_id and f.special_use = 'inbox' and f.missing_since is null)
       order by m.thread_id, m.received_at desc, m.id desc`.execute(trx);
    const inInbox = latest.rows;
    if (inInbox.length) {
      const locations = await trx
        .selectFrom("message_locations as l")
        .innerJoin("folders as f", "f.id", "l.folder_id")
        .select(["l.folder_id", "l.uid"])
        .where("l.tenant_id", "=", mailbox.tenantId)
        .where("l.message_id", "in", inInbox.map((r) => r.message_id))
        .where("f.missing_since", "is", null)
        .execute();
      const changes: FlagChange[] = locations.map((l) => ({ folderId: l.folder_id, uid: String(l.uid), flag: "\\Seen", value: false }));
      const applied = await applyLocalFlagChanges(trx, mailbox.tenantId, changes);
      if (applied.applied.length) await enqueueMailJob(trx, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${mailbox.mailboxId}` });
    }
    // The reminder, on the same rules as new mail: the mailbox's switch, an active user with a device.
    const pushed = inInbox.length
      ? await sql`
          insert into push_events (tenant_id, user_id, kind, mailbox_id, thread_id)
          select ${mailbox.tenantId}, mb.user_id, 'snooze', mb.id, t.id
            from unnest(${inInbox.map((r) => r.thread_id)}::uuid[]) as t(id)
            join mailboxes mb on mb.tenant_id = ${mailbox.tenantId} and mb.id = ${mailbox.mailboxId}
            join users u on u.tenant_id = mb.tenant_id and u.id = mb.user_id
           where mb.push_new_mail and mb.status <> 'removing' and u.status = 'active'
             and exists (select 1 from push_targets pt where pt.tenant_id = mb.tenant_id and pt.user_id = mb.user_id)`.execute(trx)
      : { numAffectedRows: 0n };
    // Every woken thread changed (its snooze), also those not marked unread; last: the change lock.
    await recordMailChanges(trx, mailbox, { threadUpserts: ids });
    return { woken: ids.length, notified: Number(pushed.numAffectedRows ?? 0) };
  });
}

export interface SnoozeWaker {
  stop(): Promise<void>;
}

/** Wake time precision: the wake runs every `everyMs` (default 15 s); never two passes at once; failures are logged. */
export function startSnoozeWaker(deps: { db: Kysely<Database>; log: Log }, options: { everyMs?: number } = {}): SnoozeWaker {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const pass = async () => {
    try {
      await wakeDueSnoozes(deps.db, deps.log);
    } catch (error) {
      deps.log({ msg: "snooze pass failed", errorClass: error instanceof Error ? error.name : "unknown" });
    }
    if (!stopped) timer = setTimeout(() => (current = pass()), options.everyMs ?? 15_000);
  };
  timer = setTimeout(() => (current = pass()), 0);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
