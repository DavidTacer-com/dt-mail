import { CONTACTS_VERSION, recordContactEvents, sql, type ContactEvent, type Database, type Kysely } from "@dt-mail/db";
import { describeError } from "../folders/sync.js";
import type { Log } from "../worker.js";
import { messageEvents } from "./events.js";

/** Messages counted per transaction. */
export const CONTACTS_BATCH = 500;

export interface ContactsIndexResult {
  /** Messages looked at (counted or skipped); fewer than the batch size = nothing left. */
  scanned: number;
  /** Contact events written. */
  events: number;
}

/**
 * Counts the messages of a mailbox below `CONTACTS_VERSION` into `contacts`, newest first, one batch per call in one
 * transaction (TASK-039, ADR-054). New mail, the Sent copies of sends and the backfill of existing mail are this one
 * step; progress lives in `messages.contacts_version`, so it resumes after a stop and never counts a message twice.
 * Database only, no IMAP. Rows locked by another transaction are left for a later batch. Logs counts, never addresses.
 */
export async function indexContacts(deps: { db: Kysely<Database>; log: Log }, mailboxId: string, options: { limit?: number } = {}): Promise<ContactsIndexResult> {
  const started = Date.now();
  try {
    const result = await deps.db.transaction().execute(async (trx) => {
      const box = await trx.selectFrom("mailboxes").select(["tenant_id", "user_id"]).where("id", "=", mailboxId).executeTakeFirst();
      if (!box) return { scanned: 0, events: 0 };
      const rows = await trx
        .selectFrom("messages as m")
        .select([
          "m.id",
          "m.from_addrs",
          "m.to_addrs",
          "m.cc_addrs",
          "m.bcc_addrs",
          "m.sent_at",
          "m.received_at",
          "m.draft",
          sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id where l.message_id = m.id and f.special_use = 'sent')`.as("in_sent"),
          sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id where l.message_id = m.id and (f.special_use is null or f.special_use not in ('drafts', 'trash', 'junk')))`.as("in_live"),
          sql<boolean>`m.message_id_hdr is not null and exists (select 1 from outbox o where o.mailbox_id = m.mailbox_id and o.state = 'sent' and o.message_id = btrim(m.message_id_hdr, '<>'))`.as("counted_by_send"),
        ])
        .where("m.mailbox_id", "=", mailboxId)
        .where("m.contacts_version", "<", CONTACTS_VERSION)
        .orderBy("m.received_at", "desc")
        .orderBy("m.id", "desc")
        .limit(options.limit ?? CONTACTS_BATCH)
        .forUpdate("m")
        .skipLocked()
        .execute();
      if (!rows.length) return { scanned: 0, events: 0 };
      const events: ContactEvent[] = rows.flatMap((r) => messageEvents(r));
      await recordContactEvents(trx, { tenantId: box.tenant_id, userId: box.user_id, mailboxId }, events);
      await trx
        .updateTable("messages")
        .set({ contacts_version: CONTACTS_VERSION })
        .where("id", "in", rows.map((r) => r.id))
        .execute();
      return { scanned: rows.length, events: events.length };
    });
    if (result.scanned) deps.log({ msg: "contacts counted", mailboxId, scanned: result.scanned, events: result.events, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "contacts count failed", mailboxId, error: describeError(error), ms: Date.now() - started });
    throw error;
  }
}
