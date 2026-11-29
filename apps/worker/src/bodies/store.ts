import { sql, type Database, type Kysely } from "@dt-mail/db";
import { BODY_VERSION, SNIPPET_VERSION } from "@dt-mail/mail-html";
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
      // search_version 0: the search document is written again with the body (TASK-020, ADR-043).
      .set({ snippet: body.snippet, snippet_version: SNIPPET_VERSION, body_version: BODY_VERSION, search_version: 0, body_state: "fetched", body_error: null, body_attempts: 0, updated_at: sql<Date>`now()` })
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

/**
 * Replaces a stored body with a re-fetched, re-sanitised one (TASK-016e, ADR-040): text, HTML, remote-image count,
 * truncation and snippet, and brings the row to the current versions. Attachments are left as they are (their ids may be
 * in clients' signed links). Only a row that is still `fetched` and below `BODY_VERSION` is touched, so a newer store
 * (a lazy fetch, a reset) wins. Returns whether anything a client shows changed (those rows get change records).
 */
export async function replaceSanitizedBody(db: Kysely<Database>, mailbox: MailboxRef, messageId: string, body: FetchedBody): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    // Thread lock before the message row lock (lock order, see lockThreads): the thread snippet may change.
    await lockThreads(trx, mailbox.mailboxId);
    const row = await trx
      .selectFrom("messages as m")
      .leftJoin("message_bodies as b", "b.message_id", "m.id")
      .select(["m.snippet", "m.thread_id", "b.message_id as stored", "b.text_body", "b.html_body", "b.remote_images", "b.truncated"])
      .where("m.id", "=", messageId)
      .where("m.tenant_id", "=", mailbox.tenantId)
      .where("m.mailbox_id", "=", mailbox.mailboxId)
      .where("m.body_state", "=", "fetched")
      .where("m.body_version", "<", BODY_VERSION)
      .forUpdate("m")
      .executeTakeFirst();
    if (!row) return false;
    const changed =
      row.stored === null ||
      row.text_body !== body.text ||
      row.html_body !== body.html ||
      row.remote_images !== body.remoteImages ||
      row.truncated !== body.truncated ||
      row.snippet !== body.snippet;
    await trx
      .updateTable("messages")
      .set({
        snippet: body.snippet,
        snippet_version: SNIPPET_VERSION,
        body_version: BODY_VERSION,
        body_attempts: 0,
        // A changed body is indexed again (TASK-020, ADR-043).
        ...(changed ? { updated_at: sql<Date>`now()`, search_version: 0 } : {}),
      })
      .where("id", "=", messageId)
      .execute();
    if (!changed) return false;
    await trx
      .insertInto("message_bodies")
      .values({ message_id: messageId, tenant_id: mailbox.tenantId, text_body: body.text, html_body: body.html, remote_images: body.remoteImages, truncated: body.truncated })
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
    const threads = await threadsOf(trx, mailbox, [messageId]);
    const refreshed = row.snippet !== body.snippet ? await refreshThreads(trx, mailbox, threads) : { upserted: [], deleted: [] };
    await recordMailChanges(trx, mailbox, { messageUpserts: row.thread_id ? [messageId] : [], threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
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
