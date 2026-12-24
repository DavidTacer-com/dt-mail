import { Controller, Get, Header, Inject, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { cursorField, decodeCursor } from "../common/cursor.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import { ApiPage, toPage, type Page } from "../common/page.js";
import { DB } from "../db/db.module.js";
import { ThreadSummaryDto } from "../mail/mail.dto.js";
import { scopeMailboxes, scopeOf, summaries, viewScope } from "../mail/mail.queries.js";
import { isTimeZone, parseSearchQuery } from "./query.js";
import { SearchQueryDto } from "./search.dto.js";
import { searchThreads } from "./search.queries.js";

const THREAD_CURSOR = { lastMessageAt: cursorField.timestamp, id: cursorField.uuid } as const;

/** Full-text search over the caller's mail (TASK-020, ADR-043). The query string is never logged. */
@ApiTags("search")
@ApiAuth()
@Controller("search")
export class SearchController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /**
   * Threads with a message that matches every term, newest first (`lastMessageAt` desc, `id` desc; the same summaries
   * and cursor as `GET /threads`). Without `mailboxId` all the caller's mailboxes (All inboxes), with `domain` those in
   * that domain (ADR-049); another user's mailbox, or a domain the caller has no mailbox in, is 404. With `view` only what
   * that view lists (TASK-080; a folder that is not the caller's is 404). A query with nothing to search for (only punctuation) returns an empty page.
   */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiPage(ThreadSummaryDto)
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async search(@CurrentPrincipal() p: Principal, @Query() q: SearchQueryDto): Promise<Page<ThreadSummaryDto>> {
    const timeZone = q.tz ?? "UTC";
    if (!isTimeZone(timeZone)) throw new ApiException("validation_failed", "tz is not a known time zone", [{ field: "tz", issue: "invalid" }]);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor, THREAD_CURSOR);
    let scope;
    let mailboxIds: string[];
    let view;
    if (q.view !== undefined) {
      // Only in the open view (TASK-080): the same mailboxes, folder check and location condition as its list.
      const resolved = await viewScope(this.db, p, { ...q, view: q.view });
      if (!resolved) return { items: [], nextCursor: null };
      ({ scope, mailboxIds } = resolved);
      view = { view: q.view, condition: resolved.inView, unread: q.unread };
    } else {
      if (q.folderId !== undefined) throw new ApiException("validation_failed", "folderId is only allowed with view=folder", [{ field: "folderId", issue: "not_allowed" }]);
      if (q.unread !== undefined) throw new ApiException("validation_failed", "unread is only allowed with view", [{ field: "unread", issue: "not_allowed" }]);
      scope = await scopeOf(this.db, p);
      mailboxIds = scopeMailboxes(scope, q);
    }
    const rows = await searchThreads(this.db, {
      tenantId: p.tenantId,
      mailboxIds,
      view,
      terms: parseSearchQuery(q.q),
      timeZone,
      take: q.limit + 1,
      after: after && { lastMessageAt: String(after.lastMessageAt), id: String(after.id) },
    });
    const page = toPage(
      rows,
      q.limit,
      (r) => ({ lastMessageAt: r.last_message_at!.toISOString(), id: r.id }),
      (r) => r,
    );
    return { items: await summaries(this.db, scope, page.items), nextCursor: page.nextCursor };
  }
}
