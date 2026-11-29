import { addressText, SEARCH_VERSION, writeSearchDocuments, type Database, type Kysely } from "@dt-mail/db";
import { htmlText, looksLikeHtml } from "@dt-mail/mail-html";
import { describeError } from "../folders/sync.js";
import type { Log } from "../worker.js";

/** Messages indexed per transaction (each may be one HTML parse). */
export const SEARCH_INDEX_BATCH = 250;

export interface SearchIndexResult {
  /** Messages whose search document was written. */
  indexed: number;
}

/** Body text of a search document: the text part unless it carries HTML, else the HTML's visible text. */
export function searchBodyText(text: string | null, html: string | null): string {
  if (text && !looksLikeHtml(text)) return text;
  if (html) return htmlText(html).text;
  return text ? htmlText(text).text : "";
}

/**
 * Writes the search documents of messages below `SEARCH_VERSION` (new mail, mail whose body was stored or replaced
 * since, everything after a rules bump), newest first, one batch per call in one transaction (TASK-020, ADR-042).
 * Database only, no IMAP. Resumable: progress lives in `messages.search_version`. Rows locked by another transaction (a
 * body being stored) are skipped and taken by a later batch, so a body stored meanwhile is never marked indexed.
 * Logs counts, never text.
 */
export async function indexSearch(deps: { db: Kysely<Database>; log: Log }, mailboxId: string, options: { limit?: number } = {}): Promise<SearchIndexResult> {
  const started = Date.now();
  try {
    const indexed = await deps.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom("messages as m")
        .leftJoin("message_bodies as b", "b.message_id", "m.id")
        .select(["m.id", "m.tenant_id", "m.subject", "m.from_addrs", "m.to_addrs", "m.cc_addrs", "m.bcc_addrs", "b.text_body", "b.html_body"])
        .where("m.mailbox_id", "=", mailboxId)
        .where("m.search_version", "<", SEARCH_VERSION)
        .orderBy("m.received_at", "desc")
        .orderBy("m.id", "desc")
        .limit(options.limit ?? SEARCH_INDEX_BATCH)
        .forUpdate("m")
        .skipLocked()
        .execute();
      await writeSearchDocuments(
        trx,
        rows.map((r) => ({
          messageId: r.id,
          tenantId: r.tenant_id,
          mailboxId,
          subject: r.subject ?? "",
          from: addressText(r.from_addrs),
          to: addressText([...r.to_addrs, ...r.cc_addrs, ...r.bcc_addrs]),
          body: searchBodyText(r.text_body, r.html_body),
        })),
      );
      return rows.length;
    });
    if (indexed) deps.log({ msg: "search indexed", mailboxId, indexed, ms: Date.now() - started });
    return { indexed };
  } catch (error) {
    deps.log({ msg: "search index failed", mailboxId, error: describeError(error), ms: Date.now() - started });
    throw error;
  }
}
