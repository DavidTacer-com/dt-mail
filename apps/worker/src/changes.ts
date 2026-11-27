import { recordChanges, type ChangeInput, type Database, type Kysely } from "@dt-mail/db";
import type { MailboxRef } from "./folders/store.js";

/** What a sync step changed, by entity id (`GET /api/v1/sync` change records, ADR-013). */
export interface MailChanges {
  messageUpserts?: readonly string[];
  messageDeletes?: readonly string[];
  threadUpserts?: readonly string[];
  threadDeletes?: readonly string[];
  labelUpserts?: readonly string[];
  labelDeletes?: readonly string[];
}

/**
 * Records the change records of one sync step for the mailbox's user, inside the step's transaction (same commit as the
 * data change). Call it last: it takes the per-user change lock, which is held until commit (lock order: envelope
 * mailbox lock → folder lock → thread lock → rows → per-user change lock). Deletes go after upserts, so an entity that
 * is both upserted and deleted in one step ends deleted.
 */
export async function recordMailChanges(trx: Kysely<Database>, mailbox: MailboxRef, changes: MailChanges): Promise<void> {
  const entries: [ChangeInput["entity"], ChangeInput["op"], readonly string[] | undefined][] = [
    ["label", "upsert", changes.labelUpserts],
    ["thread", "upsert", changes.threadUpserts],
    ["message", "upsert", changes.messageUpserts],
    ["message", "delete", changes.messageDeletes],
    ["thread", "delete", changes.threadDeletes],
    ["label", "delete", changes.labelDeletes],
  ];
  if (!entries.some(([, , ids]) => ids?.length)) return;
  const owner = await trx
    .selectFrom("mailboxes")
    .select("user_id")
    .where("id", "=", mailbox.mailboxId)
    .where("tenant_id", "=", mailbox.tenantId)
    .executeTakeFirst();
  if (!owner) return; // mailbox deleted meanwhile: its rows go with it (cascade), nobody to tell
  const records: ChangeInput[] = [];
  for (const [entity, op, ids] of entries) {
    for (const entityId of new Set(ids ?? [])) records.push({ tenantId: mailbox.tenantId, userId: owner.user_id, entity, entityId, op });
  }
  await recordChanges(trx, records);
}
