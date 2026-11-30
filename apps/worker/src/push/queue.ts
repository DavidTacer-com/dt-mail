import { sql, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";

/** Mail older than this (INTERNALDATE) is never notified: a server restore or a late copy is not "new". */
export const MAX_AGE_HOURS = 24;

/**
 * Queues push notifications for messages a batch just created in a mailbox's Inbox (TASK-022-2, ADR-058). Runs inside
 * the batch's transaction, so a message is queued exactly when its row is created (`push_events.message_id` is unique:
 * a repeated pass queues nothing twice). Left out: mail already read (\Seen in this Inbox), drafts, mail from any of the
 * user's own addresses, mail older than 24 h, a mailbox switched off or being removed, a user who is not active or has
 * no device. Ids only; nothing about the mail is copied.
 */
export async function queueNewMailPush(trx: Kysely<Database>, mailbox: MailboxRef, folderId: string, messageIds: string[]): Promise<number> {
  if (messageIds.length === 0) return 0;
  const r = await sql`
    insert into push_events (tenant_id, user_id, kind, mailbox_id, message_id)
    select m.tenant_id, mb.user_id, 'mail', m.mailbox_id, m.id
      from messages m
      join mailboxes mb on mb.tenant_id = m.tenant_id and mb.id = m.mailbox_id
      join users u on u.tenant_id = mb.tenant_id and u.id = mb.user_id
     where m.tenant_id = ${mailbox.tenantId}
       and m.mailbox_id = ${mailbox.mailboxId}
       and m.id = any(${messageIds}::uuid[])
       and not m.draft
       and m.received_at > now() - make_interval(hours => ${MAX_AGE_HOURS})
       and mb.push_new_mail
       and mb.status <> 'removing'
       and u.status = 'active'
       and exists (select 1 from message_locations l where l.message_id = m.id and l.folder_id = ${folderId} and not l.seen)
       and exists (select 1 from push_targets t where t.tenant_id = mb.tenant_id and t.user_id = mb.user_id)
       and not exists (
         select 1 from mailboxes own
          where own.tenant_id = mb.tenant_id and own.user_id = mb.user_id
            and lower(own.address) = lower(m.from_addrs -> 0 ->> 'address'))
    on conflict (message_id) do nothing`.execute(trx);
  return Number(r.numAffectedRows ?? 0);
}
