import { sql, type Database, type Kysely } from "@dt-mail/db";
import { buildSnippet, SNIPPET_VERSION } from "@dt-mail/mail-html";
import { recordMailChanges } from "../changes.js";
import { describeError } from "../folders/sync.js";
import { lockThreads, refreshThreads, threadsOf } from "../threads/assign.js";
import type { Log } from "../worker.js";

/** Messages rebuilt per transaction (each is one HTML parse; the thread lock is held meanwhile). */
export const SNIPPET_REBUILD_BATCH = 200;

export interface SnippetRebuildResult {
  /** Rows brought to the current version. */
  scanned: number;
  /** Rows whose snippet text changed (these produce change records). */
  changed: number;
}

/**
 * Rebuilds the snippets of fetched messages built with older rules (`snippet_version < SNIPPET_VERSION`, ADR-038) from
 * their stored bodies; one batch per call, in one transaction. Resumable: progress lives in the rows, so a stopped
 * worker continues where it was. Only changed snippets are written as change records (messages, and their threads,
 * whose snippet follows the latest message). Database only, no IMAP. Logs counts, never snippet text.
 */
export async function rebuildSnippets(
  deps: { db: Kysely<Database>; log: Log },
  mailboxId: string,
  options: { limit?: number } = {},
): Promise<SnippetRebuildResult> {
  const started = Date.now();
  try {
    const result = await deps.db.transaction().execute(async (trx) => {
      const mailbox = await trx.selectFrom("mailboxes").select(["id", "tenant_id"]).where("id", "=", mailboxId).executeTakeFirst();
      if (!mailbox) return { scanned: 0, changed: 0 };
      const ref = { tenantId: mailbox.tenant_id, mailboxId };
      // Thread lock before the message row locks (lock order, see lockThreads): thread snippets change too.
      await lockThreads(trx, mailboxId);
      const rows = await trx
        .selectFrom("messages as m")
        .leftJoin("message_bodies as b", "b.message_id", "m.id")
        .select(["m.id", "m.snippet", "m.from_addrs", "b.text_body", "b.html_body"])
        .where("m.tenant_id", "=", ref.tenantId)
        .where("m.mailbox_id", "=", mailboxId)
        .where("m.body_state", "=", "fetched")
        .where("m.snippet_version", "<", SNIPPET_VERSION)
        .orderBy("m.id")
        .limit(options.limit ?? SNIPPET_REBUILD_BATCH)
        .forUpdate("m")
        .execute();
      if (!rows.length) return { scanned: 0, changed: 0 };

      const ids: string[] = [];
      const snippets: (string | null)[] = [];
      const changed: string[] = [];
      for (const r of rows) {
        // A fetched row without a stored body keeps its snippet (nothing to rebuild from).
        const next = r.text_body === null && r.html_body === null ? r.snippet : buildSnippet({ text: r.text_body, html: r.html_body, fromName: r.from_addrs[0]?.name });
        ids.push(r.id);
        snippets.push(next);
        if (next !== r.snippet) changed.push(r.id);
      }
      await sql`
        update messages m set snippet = u.s, snippet_version = ${SNIPPET_VERSION}, updated_at = case when m.snippet is distinct from u.s then now() else m.updated_at end
        from unnest(${ids}::uuid[], ${snippets}::text[]) as u(id, s)
        where m.id = u.id and m.mailbox_id = ${mailboxId}`.execute(trx);
      if (changed.length) {
        const threads = await threadsOf(trx, ref, changed);
        const refreshed = await refreshThreads(trx, ref, threads);
        const threaded = await trx.selectFrom("messages").select("id").where("id", "in", changed).where("thread_id", "is not", null).execute();
        // Last: the per-user change lock (lock order).
        await recordMailChanges(trx, ref, { messageUpserts: threaded.map((m) => m.id), threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted });
      }
      return { scanned: rows.length, changed: changed.length };
    });
    if (result.scanned) deps.log({ msg: "snippets rebuilt", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "snippet rebuild failed", mailboxId, error: describeError(error), ms: Date.now() - started });
    throw error;
  }
}
