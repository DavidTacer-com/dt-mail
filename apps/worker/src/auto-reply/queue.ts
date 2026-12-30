import { AUTO_REPLY_MAX_AGE_DAYS, autoReplySkipReason } from "@dt-mail/core";
import { enqueueMailJob, sql, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";

// Automatic replies (TASK-083, ADR-091), part one: which new Inbox mail gets one. Decided in the transaction that creates
// the message rows (the same hook as push and rules, never the initial pass), queued in `auto_reply_queue`, and sent
// by the `autoreply.send` mail job (`send.ts`). Ids only; nothing about the mail is logged.

/** Mail job that sends a mailbox's queued automatic replies (SMTP only, no IMAP). */
export const AUTO_REPLY_SEND = "autoreply.send";

/** The mailbox's reply while it is on and inside its window (database clock), else null. */
export async function activeAutoReply(db: Kysely<Database>, mailbox: MailboxRef): Promise<{ userId: string; subject: string; body: string; since: Date } | null> {
  const row = await db
    .selectFrom("auto_reply_mailboxes as am")
    .innerJoin("auto_reply_settings as s", (j) => j.onRef("s.tenant_id", "=", "am.tenant_id").onRef("s.user_id", "=", "am.user_id"))
    .innerJoin("mailboxes as mb", (j) => j.onRef("mb.tenant_id", "=", "am.tenant_id").onRef("mb.id", "=", "am.mailbox_id"))
    .innerJoin("users as u", (j) => j.onRef("u.tenant_id", "=", "am.tenant_id").onRef("u.id", "=", "am.user_id"))
    .select([
      "am.user_id",
      sql<string>`coalesce(am.subject, s.subject)`.as("subject"),
      sql<string>`coalesce(am.body, s.body)`.as("body"),
      // Mail that arrived before the reply was switched on (or its text changed), or before its first day, gets none.
      sql<Date>`greatest(s.period_started_at, coalesce(s.starts_at, s.period_started_at))`.as("since"),
    ])
    .where("am.tenant_id", "=", mailbox.tenantId)
    .where("am.mailbox_id", "=", mailbox.mailboxId)
    .where("s.enabled", "=", true)
    .where((eb) => eb.or([eb("s.starts_at", "is", null), eb("s.starts_at", "<=", sql<Date>`now()`)]))
    .where((eb) => eb.or([eb("s.ends_at", "is", null), eb("s.ends_at", ">", sql<Date>`now()`)]))
    .where("mb.status", "=", "active")
    .where("u.status", "=", "active")
    .executeTakeFirst();
  if (!row || !row.body.trim()) return null;
  return { userId: row.user_id, subject: row.subject, body: row.body, since: new Date(row.since) };
}

/** The user's own addresses (every mailbox), lower case. */
export async function ownAddresses(db: Kysely<Database>, tenantId: string, userId: string): Promise<Set<string>> {
  const rows = await db.selectFrom("mailboxes").select("address").where("tenant_id", "=", tenantId).where("user_id", "=", userId).execute();
  return new Set(rows.map((r) => r.address.trim().toLowerCase()));
}

/**
 * Queues an automatic reply for each of `messageIds` (rows just created in the mailbox's Inbox) that may get one, and
 * the job that sends them. Left out: the mailbox does not answer now; drafts; mail marked automatic, bulk or from a list
 * (`suppressed`: by its headers; or a List-Unsubscribe); mail a rule or the block list sends to Spam or Trash (`away`);
 * mail from the user's own or a no-reply address, or another automatic answer by its subject; mail that arrived before
 * the reply was switched on or more than two days ago. The once-per-sender interval and the daily cap are applied when
 * sending. Returns how many were queued.
 */
export async function queueAutoReplies(trx: Kysely<Database>, mailbox: MailboxRef, messageIds: readonly string[], suppressed: ReadonlySet<string>, away: readonly string[]): Promise<number> {
  const skip = new Set([...suppressed, ...away]);
  const candidates = messageIds.filter((id) => !skip.has(id));
  if (!candidates.length) return 0;
  const reply = await activeAutoReply(trx, mailbox);
  if (!reply) return 0;
  const own = await ownAddresses(trx, mailbox.tenantId, reply.userId);
  const messages = await trx
    .selectFrom("messages")
    .select(["id", "from_addrs", "subject", "draft", "received_at", "unsubscribe_url", "unsubscribe_mailto"])
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where("id", "in", candidates)
    .execute();
  const oldest = Math.max(reply.since.getTime(), Date.now() - AUTO_REPLY_MAX_AGE_DAYS * 86_400_000);
  const ids = messages
    .filter((m) => !m.draft && !m.unsubscribe_url && !m.unsubscribe_mailto)
    .filter((m) => new Date(m.received_at).getTime() >= oldest)
    .filter((m) => autoReplySkipReason((m.from_addrs ?? [])[0]?.address, m.subject, own) === null)
    .map((m) => m.id);
  if (!ids.length) return 0;
  const inserted = await trx
    .insertInto("auto_reply_queue")
    .values(ids.map((id) => ({ message_id: id, tenant_id: mailbox.tenantId, mailbox_id: mailbox.mailboxId })))
    .onConflict((oc) => oc.column("message_id").doNothing())
    .returning("message_id")
    .execute();
  if (inserted.length) await enqueueMailJob(trx, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: AUTO_REPLY_SEND, payload: {}, dedupeKey: `autoreply:${mailbox.mailboxId}` });
  return inserted.length;
}
