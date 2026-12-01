import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { scopeOf, threadOf } from "../mail/mail.queries.js";
import type { StoredSummaryDto } from "./assist.dto.js";
import type { AiEvent } from "./gateway.js";

// Stored thread summaries (TASK-028b, ADR-065): the latest summary per user and thread, so "Povzetek" stays after
// navigation, a reload and on other devices. Derived mail content like the cache; never the prompt; never logged.

export interface SummaryTarget {
  tenantId: string;
  userId: string;
  mailboxId: string;
  threadId: string;
  basedOnMessageId: string;
  language: "sl" | "en";
}

/** Longest summary stored (characters); the summary's output cap keeps real ones far below. */
const MAX_TEXT = 20_000;

/**
 * Passes the stream through and stores the text when it ends with `done` (before `done` goes out, so a client that
 * refetches on `done` sees the new row). A stopped, failed or empty answer stores nothing and keeps the earlier summary.
 * A store failure is logged (ids only) and the answer still ends normally.
 */
export async function* storeOnDone(db: Kysely<Database>, target: SummaryTarget, stream: AsyncIterable<AiEvent>): AsyncGenerator<AiEvent> {
  let text = "";
  for await (const e of stream) {
    if (e.type === "text") text += e.text;
    if (e.type === "done" && text.trim() && e.stopReason !== "refusal") {
      try {
        await saveSummary(db, target, text.trim().slice(0, MAX_TEXT), e.model, e.omittedBlocks);
      } catch (error) {
        process.stderr.write(`${JSON.stringify({ level: "warn", event: "ai_summary_store_failed", errorClass: error instanceof Error ? error.constructor.name : typeof error })}\n`);
      }
    }
    yield e;
  }
}

async function saveSummary(db: Kysely<Database>, t: SummaryTarget, text: string, model: string, omittedBlocks: number): Promise<void> {
  await db
    .insertInto("ai_summaries")
    .values({ tenant_id: t.tenantId, user_id: t.userId, mailbox_id: t.mailboxId, thread_id: t.threadId, based_on_message_id: t.basedOnMessageId, language: t.language, text, model, omitted_blocks: omittedBlocks })
    .onConflict((oc) =>
      oc.columns(["tenant_id", "user_id", "thread_id"]).doUpdateSet({
        mailbox_id: t.mailboxId,
        based_on_message_id: t.basedOnMessageId,
        language: t.language,
        text,
        model,
        omitted_blocks: omittedBlocks,
        created_at: sql<Date>`now()`,
      }),
    )
    .execute();
}

/**
 * The caller's stored summary of one of their threads (404 for a foreign or unknown thread, as everywhere), with the
 * number of non-draft messages newer than the newest one it covered. Only the caller's own row: another user with the
 * same thread id (impossible across mailboxes, but never trusted) sees nothing.
 */
export async function storedSummary(db: Kysely<Database>, p: Principal, threadId: string): Promise<StoredSummaryDto | null> {
  const scope = await scopeOf(db, p);
  const thread = await threadOf(db, p, scope, threadId);
  const row = await db
    .selectFrom("ai_summaries")
    .select(["text", "created_at", "language", "based_on_message_id", "omitted_blocks"])
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .where("thread_id", "=", thread.id)
    .where("mailbox_id", "=", thread.mailbox_id)
    .executeTakeFirst();
  if (!row) return null;
  // Newer than the covered message in the summary's own order (received_at, id); if that message is gone, newer than the
  // summary itself.
  const newer = await sql<{ n: number }>`
    select count(*)::int as n from messages m
    left join messages b on b.id = ${row.based_on_message_id}::uuid and b.thread_id = m.thread_id
    where m.thread_id = ${thread.id}::uuid and m.mailbox_id = ${thread.mailbox_id}::uuid and m.tenant_id = ${p.tenantId}::uuid
      and not m.draft and m.id <> ${row.based_on_message_id}::uuid
      and (case when b.id is null then m.received_at > ${row.created_at}
                else (m.received_at, m.id) > (b.received_at, b.id) end)`.execute(db);
  return {
    text: row.text,
    createdAt: row.created_at.toISOString(),
    language: row.language,
    basedOnMessageId: row.based_on_message_id,
    omittedBlocks: row.omitted_blocks,
    newMessages: newer.rows[0]?.n ?? 0,
  };
}

/** Every stored summary of the user (AI turned off, TASK-028b). */
export async function deleteSummaries(db: Kysely<Database>, p: Principal): Promise<void> {
  await db.deleteFrom("ai_summaries").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
}
