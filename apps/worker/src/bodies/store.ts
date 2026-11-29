import { sql, type Database, type Kysely } from "@dt-mail/db";
import { SNIPPET_VERSION } from "@dt-mail/mail-html";
import { recordMailChanges } from "../changes.js";
import type { MailboxRef } from "../folders/store.js";
import { lockThreads, refreshThreads, threadsOf } from "../threads/assign.js";
import type { FetchedBody } from "./fetch.js";

/**
 * Stores a fetched body, its snippet and attachment metadata, and marks the message `fetched`, in one transaction.
 * Returns false when the message was deleted meanwhile (folder purge, reset).
 */
export async function storeBody(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, body: FetchedBody): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    // Thread lock before the message row lock (lock order, see lockThreads): the thread snippet changes too.
    await lockThreads(trx, mailbox.mailboxId);
    const updated = await trx
      .updateTable("messages")
      .set({ snippet: body.snippet, snippet_version: SNIPPET_VERSION, body_state: "fetched", body_error: null, body_attempts: 0, updated_at: sql<Date>`now()` })
      .where("id", "=", messageId)
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) return false;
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
    const threads = await threadsOf(trx, mailbox, [messageId]);
    const refreshed = await refreshThreads(trx, mailbox, threads);
    // An unthreaded message is not visible yet: threading records it (review round 1).
    await recordMailChanges(trx, mailbox, { messageUpserts: threads.length ? [messageId] : [], threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
    return true;
  });
}

/** Counts a fetch attempt before it starts, so a message that kills the connection is still counted. */
export async function countBodyAttempt(db: Kysely<Database>, mailbox: MailboxRef, messageId: string): Promise<void> {
  await db
    .updateTable("messages")
    .set((eb) => ({ body_attempts: eb("body_attempts", "+", 1) }))
    .where("id", "=", messageId)
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .execute();
}

/** Records a transient failure: the message stays `pending` (retried) until it has used `maxAttempts`. */
export async function markBodyRetry(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, error: string, maxAttempts: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable("messages")
      .set((eb) => ({
        body_error: error.slice(0, 100),
        body_state: eb.case().when("body_attempts", ">=", maxAttempts).then(sql<"failed">`'failed'`).else(eb.ref("body_state")).end(),
        updated_at: sql<Date>`now()`,
      }))
      .where("id", "=", messageId)
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .where("body_state", "=", "pending")
      .returning(["body_state", "thread_id"])
      .executeTakeFirst();
    // Only giving up is visible to clients (bodyState); a counted retry is not.
    if (row?.body_state === "failed" && row.thread_id) await recordMailChanges(trx, mailbox, { messageUpserts: [messageId] });
  });
}

/**
 * Records a permanent failure by kind only (`gone`, `structure`, `parse:<name>`, `db:<sqlstate>`); never server or
 * mail text. A message whose body is already stored keeps it (a lazy re-fetch that fails changes nothing).
 */
export async function markBodyFailed(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, error: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("messages")
      .select(["body_state", "thread_id"])
      .where("id", "=", messageId)
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .forUpdate()
      .executeTakeFirst();
    if (!before || before.body_state === "fetched") return;
    await trx
      .updateTable("messages")
      .set({ body_state: "failed", body_error: error.slice(0, 100), updated_at: sql<Date>`now()` })
      .where("id", "=", messageId)
      .execute();
    // Visible only when the state changes (pending → failed) on a threaded message.
    if (before.body_state === "pending" && before.thread_id) await recordMailChanges(trx, mailbox, { messageUpserts: [messageId] });
  });
}
