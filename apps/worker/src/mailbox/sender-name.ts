import { recordChange, sql, type Database, type Kysely } from "@dt-mail/db";

/** Same rule as the api's `displayName` (TASK-037): control characters and line/paragraph separators are refused. */
const NOT_SINGLE_LINE = /[\p{Cc}\u2028\u2029]/u;
const MAX_NAME = 200;

export type SeedOutcome = "seeded" | "none" | "waiting" | "done";

/** The From name as a sender name: trimmed, one line, within the column's limit; anything else is no name. */
export function usableName(name: string | null | undefined): string | null {
  const trimmed = name?.trim() ?? "";
  if (!trimmed || trimmed.length > MAX_NAME || NOT_SINGLE_LINE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Fills an empty sender name once (TASK-037, ADR-050): from the From name of the newest message in the mailbox's Sent
 * folder that was sent from the mailbox's own address. Runs after the Sent folder's first newest-first batch; until then
 * `waiting`. No Sent folder (after discovery), an empty one or no usable name: marked as seeded without a name (`none`).
 * The update is conditional, so a name the user set or cleared meanwhile (the api sets `display_name_seeded_at`) wins.
 * Database only; logs nothing about the name.
 */
export async function seedSenderName(db: Kysely<Database>, mailboxId: string): Promise<SeedOutcome> {
  const mailbox = await db
    .selectFrom("mailboxes")
    .select(["tenant_id", "user_id", "address", "display_name", "display_name_seeded_at"])
    .where("id", "=", mailboxId)
    .executeTakeFirst();
  if (!mailbox || mailbox.display_name !== null || mailbox.display_name_seeded_at !== null) return "done";

  const folders = await db
    .selectFrom("folders")
    .select(["id", "special_use", "initial_sync_floor", "initial_synced_at"])
    .where("mailbox_id", "=", mailboxId)
    .where("missing_since", "is", null)
    .execute();
  if (folders.length === 0) return "waiting"; // discovery has not run yet
  const sent = folders.filter((f) => f.special_use === "sent");
  if (sent.some((f) => f.initial_sync_floor === null && f.initial_synced_at === null)) return "waiting";

  let name: string | null = null;
  if (sent.length > 0) {
    const newest = await db
      .selectFrom("messages as m")
      .innerJoin("message_locations as l", "l.message_id", "m.id")
      .select(sql<string | null>`m.from_addrs->0->>'name'`.as("name"))
      .where("l.folder_id", "in", sent.map((f) => f.id))
      .where("m.mailbox_id", "=", mailboxId)
      .where(sql<string>`lower(m.from_addrs->0->>'address')`, "=", mailbox.address.toLowerCase())
      .orderBy(sql`m.sent_at desc nulls last`)
      .limit(1)
      .executeTakeFirst();
    name = usableName(newest?.name);
  }

  return db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("mailboxes")
      .set({ ...(name ? { display_name: name } : {}), display_name_seeded_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
      .where("id", "=", mailboxId)
      .where("display_name", "is", null)
      .where("display_name_seeded_at", "is", null)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) return "done";
    // The switcher and the composer's From show the name without a reload.
    if (name) await recordChange(trx, { tenantId: mailbox.tenant_id, userId: mailbox.user_id, entity: "mailbox", entityId: mailboxId, op: "upsert" });
    return name ? "seeded" : "none";
  });
}
