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
import { notFound, scopeOf, summaries } from "../mail/mail.queries.js";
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
   * and cursor as `GET /threads`). Without `mailboxId` all the caller's mailboxes (All inboxes); another user's mailbox
   * is 404. A query with nothing to search for (only punctuation) returns an empty page.
   */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiPage(ThreadSummaryDto)
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async search(@CurrentPrincipal() p: Principal, @Query() q: SearchQueryDto): Promise<Page<ThreadSummaryDto>> {
    const timeZone = q.tz ?? "UTC";
    if (!isTimeZone(timeZone)) throw new ApiException("validation_failed", "tz is not a known time zone", [{ field: "tz", issue: "invalid" }]);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor, THREAD_CURSOR);
    const scope = await scopeOf(this.db, p);
    let mailboxIds = scope.mailboxIds;
    if (q.mailboxId) {
      if (!mailboxIds.includes(q.mailboxId)) throw notFound("Mailbox");
      mailboxIds = [q.mailboxId];
    }
    const rows = await searchThreads(this.db, {
      tenantId: p.tenantId,
      mailboxIds,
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
