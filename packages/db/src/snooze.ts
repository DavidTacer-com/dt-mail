import { sql, type Kysely } from "kysely";
import type { MailboxRef } from "./mail-state.js";
import type { Database } from "./schema.js";

// Snooze (TASK-059, ADR-078) helpers shared by the api and the worker. A snooze is local state on `threads`: the IMAP
// server never hears of it, so these only ever touch the cache.

/**
 * Messages (locations) in the Inbox folders of the user's snoozed threads, per folder: what the Inbox counts leave out
 * while a conversation is snoozed (the Inbox does not list it). Few rows (`threads_snoozed`).
 */
export async function snoozedInboxCounts(db: Kysely<Database>, tenantId: string, userId: string): Promise<Map<string, { total: number; unread: number }>> {
  const rows = await sql<{ folder_id: string; total: string; unread: string }>`
    select l.folder_id, count(*) as total, count(*) filter (where not l.seen) as unread
      from threads t
      join mailboxes mb on mb.id = t.mailbox_id and mb.tenant_id = t.tenant_id
      join messages m on m.thread_id = t.id and m.mailbox_id = t.mailbox_id
      join message_locations l on l.message_id = m.id
      join folders f on f.id = l.folder_id
     where t.tenant_id = ${tenantId} and mb.user_id = ${userId} and mb.status <> 'removing'
       and t.snoozed_until is not null and f.special_use = 'inbox' and f.missing_since is null
     group by l.folder_id`.execute(db);
  return new Map(rows.rows.map((r) => [r.folder_id, { total: Number(r.total), unread: Number(r.unread) }]));
}

/**
 * New mail in a snoozed conversation wakes it at once (Gmail): of `messageIds` (just threaded), a message that is not a
 * draft, sits in the mailbox's Inbox and was received after the snooze clears its thread's snooze. `woke_at` stays as it
 * was: the new message itself puts the thread on top. Call with the thread lock held; the caller records the thread
 * change (it refreshes these threads anyway). Returns the woken threads.
 */
export async function wakeOnNewMail(trx: Kysely<Database>, mailbox: MailboxRef, messageIds: readonly string[]): Promise<string[]> {
  if (!messageIds.length) return [];
  const r = await sql<{ id: string }>`
    update threads t set snoozed_until = null, snoozed_at = null
     where t.tenant_id = ${mailbox.tenantId} and t.mailbox_id = ${mailbox.mailboxId} and t.snoozed_until is not null
       and exists (
         select 1 from messages m
           join message_locations l on l.message_id = m.id
           join folders f on f.id = l.folder_id
          where m.id = any(${[...messageIds]}::uuid[]) and m.thread_id = t.id and m.mailbox_id = t.mailbox_id
            and not m.draft and f.special_use = 'inbox' and m.received_at > t.snoozed_at)
    returning t.id`.execute(trx);
  return r.rows.map((x) => x.id);
}
