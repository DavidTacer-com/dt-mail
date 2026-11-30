import { CONTACTS_VERSION, recordContactEvents, sql, type Database, type Transaction } from "@dt-mail/db";
import { eventsOf } from "./events.js";

export interface CompletedSend {
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  draft_id: string;
  /** The Message-ID the worker gave the message (no angle brackets). */
  message_id: string | null;
}

/**
 * Counts the recipients of a send as sent, in the transaction that marks the send done, so they are suggested at once
 * and not only after the Sent copy has synced (TASK-039, ADR-052). The Sent copy is matched by Message-ID: when it is
 * stored already it is marked counted (or was counted by `indexContacts` first, then nothing is added here), and when
 * it arrives later `indexContacts` skips it because the outbox row is `sent`. Runs once per send: the caller's
 * `scheduled|sending → sent` update returns the row only the first time.
 */
export async function recordSendContacts(trx: Transaction<Database>, send: CompletedSend): Promise<void> {
  const draft = await trx.selectFrom("drafts").select(["to_addrs", "cc_addrs", "bcc_addrs"]).where("id", "=", send.draft_id).where("tenant_id", "=", send.tenant_id).executeTakeFirst();
  if (!draft) return;
  if (send.message_id) {
    const copies = await trx
      .selectFrom("messages")
      .select(["id", "contacts_version"])
      .where("mailbox_id", "=", send.mailbox_id)
      .where(sql`btrim(message_id_hdr, '<>')`, "=", send.message_id)
      .forUpdate()
      .execute();
    if (copies.some((c) => c.contacts_version >= CONTACTS_VERSION)) return;
    if (copies.length) await trx.updateTable("messages").set({ contacts_version: CONTACTS_VERSION }).where("id", "in", copies.map((c) => c.id)).execute();
  }
  const named = (l: { name: string | null; address: string }[]) => l.map((a) => ({ name: a.name ?? "", address: a.address }));
  const events = eventsOf([...named(draft.to_addrs), ...named(draft.cc_addrs), ...named(draft.bcc_addrs)], "sent", new Date());
  await recordContactEvents(trx, { tenantId: send.tenant_id, userId: send.user_id, mailboxId: send.mailbox_id }, events);
}
