import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { MailboxRef } from "../folders/store.js";
import type { FetchedBody } from "./fetch.js";

/** Stores a fetched body, its snippet and attachment metadata, and marks the message `fetched`, in one transaction. */
export async function storeBody(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, body: FetchedBody): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("messages")
      .set({ snippet: body.snippet, body_state: "fetched", body_error: null, updated_at: sql<Date>`now()` })
      .where("id", "=", messageId)
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) return; // message deleted meanwhile (folder purge, reset)
    await trx
      .insertInto("message_bodies")
      .values({
        message_id: messageId,
        tenant_id: mailbox.tenantId,
        text_body: body.text,
        html_body: body.html,
        remote_images: body.remoteImages,
        truncated: body.truncated,
      })
      .onConflict((oc) =>
        oc.column("message_id").doUpdateSet((eb) => ({
          text_body: eb.ref("excluded.text_body"),
          html_body: eb.ref("excluded.html_body"),
          remote_images: eb.ref("excluded.remote_images"),
          truncated: eb.ref("excluded.truncated"),
          fetched_at: sql<Date>`now()`,
        })),
      )
      .execute();
    await trx.deleteFrom("attachments").where("message_id", "=", messageId).execute();
    const unique = [...new Map(body.attachments.map((a) => [a.partId, a])).values()];
    if (unique.length) {
      await trx
        .insertInto("attachments")
        .values(
          unique.map((a) => ({
            tenant_id: mailbox.tenantId,
            message_id: messageId,
            part_id: a.partId,
            filename: a.filename,
            mime: a.mime,
            size: a.size,
            content_id: a.contentId,
            inline: a.inline,
          })),
        )
        .execute();
    }
  });
}

/** Records a failed fetch by kind only (`gone`, `parse`, `db:<sqlstate>`, ...); never server or mail text. */
export async function markBodyFailed(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, error: string): Promise<void> {
  await db
    .updateTable("messages")
    .set({ body_state: "failed", body_error: error.slice(0, 100), updated_at: sql<Date>`now()` })
    .where("id", "=", messageId)
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .execute();
}
