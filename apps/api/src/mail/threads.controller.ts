import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { cursorField, decodeCursor } from "../common/cursor.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import { ApiPage, toPage, type Page } from "../common/page.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { DB } from "../db/db.module.js";
import { IdParam, ThreadDetailDto, ThreadListQueryDto, ThreadSummaryDto } from "./mail.dto.js";
import { ThreadActionsBodyDto, ThreadActionsResponseDto } from "./actions.dto.js";
import { MailActions } from "./actions.service.js";
import { messageMetas, notFound, scopeMailboxes, scopeOf, summaries, summariesByIds, THREAD_COLUMNS, threadExtras, threadOf, viewCondition } from "./mail.queries.js";

const THREAD_CURSOR = { lastMessageAt: cursorField.timestamp, id: cursorField.uuid } as const;

/** Thread list and thread view (TASK-031), over the sync engine's cache (ADR-002). */
@ApiTags("threads")
@ApiAuth()
@Controller("threads")
export class ThreadsController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CapabilityUrls) private readonly caps: CapabilityUrls,
    @Inject(MailActions) private readonly actions: MailActions,
  ) {}

  /**
   * Read/unread and star on whole threads (unread and star act on the latest message, like Gmail; read and unstar on
   * all). The change is local at once — the response shows it — and is written to IMAP by the worker. `undo.token`
   * with action `restore` puts back exactly what this action changed (single use, 10 minutes). Any foreign or unknown
   * id makes the whole request 404. Moves move the threads' locations locally at once (the worker moves them on the
   * server, TASK-013-2); a missing Trash, Archive or Junk is created on first use (ADR-044). 409 `conflict`, nothing
   * changes: `<role>_folder_not_created` (the server refused to create it a moment ago) or `no_<role>_folder`.
   */
  @Post("actions")
  @HttpCode(200)
  @ApiOkResponse({ type: ThreadActionsResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  async act(@CurrentPrincipal() p: Principal, @Body() body: ThreadActionsBodyDto): Promise<ThreadActionsResponseDto> {
    const outcome = await this.actions.onThreads(p, body.action, body.threadIds, body.undoToken, body.folderId, body.view);
    const scope = await scopeOf(this.db, p);
    return { items: await summariesByIds(this.db, p, scope, outcome.threadIds), undo: outcome.undo };
  }

  /**
   * Threads of a view, newest first (`lastMessageAt` desc, `id` desc). `lastMessageAt` and `snippet` come from the
   * thread's newest message that is not a draft (a saved draft never moves a thread; a sent reply does); in Drafts
   * `lastMessageAt` is the newest draft's time (ADR-063). A thread is in a view when one of its messages
   * is in the view's folder (inbox, sent, archive, trash, junk, or `folderId`); starred = a flagged message outside
   * Trash and Junk; drafts = in Drafts, or a draft-flagged message outside Trash and Junk. Without `mailboxId` the
   * list is unified over all the caller's mailboxes; `domain` limits it to the caller's mailboxes in that domain (a domain
   * group, ADR-049). The summary describes the whole thread.
   */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiPage(ThreadSummaryDto)
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async list(@CurrentPrincipal() p: Principal, @Query() q: ThreadListQueryDto): Promise<Page<ThreadSummaryDto>> {
    if (q.view === "folder" && !q.folderId) throw new ApiException("validation_failed", "folderId is required for view=folder", [{ field: "folderId", issue: "required" }]);
    if (q.view !== "folder" && q.folderId) throw new ApiException("validation_failed", "folderId is only allowed with view=folder", [{ field: "folderId", issue: "not_allowed" }]);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor, THREAD_CURSOR);
    const scope = await scopeOf(this.db, p);
    let mailboxIds = scopeMailboxes(scope, q);
    if (q.folderId) {
      const folder = mailboxIds.length
        ? await this.db
            .selectFrom("folders")
            .select("mailbox_id")
            .where("id", "=", q.folderId)
            .where("tenant_id", "=", p.tenantId)
            .where("mailbox_id", "in", mailboxIds)
            .where("missing_since", "is", null)
            .executeTakeFirst()
        : undefined;
      if (!folder) throw notFound("Folder");
      mailboxIds = [folder.mailbox_id];
    }
    if (!mailboxIds.length) return { items: [], nextCursor: null };
    const inView = await viewCondition(this.db, p.tenantId, mailboxIds, q.view, q.folderId);
    if (!inView) return { items: [], nextCursor: null };

    // Sort time (ADR-063): the newest non-draft message (`last_message_at`); in Drafts the newest draft, so a draft saved
    // just now is on top there while the folder views keep the thread where its mail is.
    const at = q.view === "drafts" ? sql<Date>`coalesce(t.last_draft_at, t.last_message_at)` : sql<Date>`t.last_message_at`;
    // One keyset query per mailbox (each walks threads_mailbox_list in order), merged here: `mailbox_id in (…)` would
    // sort every thread of the user on each page (review round 1). Users have a handful of mailboxes.
    const perMailbox = await Promise.all(
      mailboxIds.map((mailboxId) => {
        let query = this.db
          .selectFrom("threads as t")
          .select([...THREAD_COLUMNS.filter((c) => c !== "t.last_message_at"), at.as("last_message_at")])
          .where("t.tenant_id", "=", p.tenantId)
          .where("t.mailbox_id", "=", mailboxId)
          .where("t.last_message_at", "is not", null)
          .where(
            sql<boolean>`exists (select 1 from messages m join message_locations l on l.message_id = m.id
              where m.thread_id = t.id and m.mailbox_id = t.mailbox_id and ${inView})`,
          );
        if (q.unread === true) query = query.where("t.unread_count", ">", 0);
        if (q.unread === false) query = query.where("t.unread_count", "=", 0);
        if (after) query = query.where(sql<boolean>`(${at}, t.id) < (${String(after.lastMessageAt)}::timestamptz, ${String(after.id)}::uuid)`);
        return query
          .orderBy(at, "desc")
          .orderBy("t.id", "desc")
          .limit(q.limit + 1)
          .execute();
      }),
    );
    const rows = perMailbox
      .flat()
      .sort((a, b) => b.last_message_at!.getTime() - a.last_message_at!.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(0, q.limit + 1);
    const page = toPage(
      rows,
      q.limit,
      (r) => ({ lastMessageAt: r.last_message_at!.toISOString(), id: r.id }),
      (r) => r,
    );
    return { items: await summaries(this.db, scope, page.items), nextCursor: page.nextCursor };
  }

  /** One thread with its messages, oldest first. Bodies come from `GET /messages/:id/body`. */
  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: ThreadDetailDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async get(@CurrentPrincipal() p: Principal, @Param() params: IdParam): Promise<ThreadDetailDto> {
    const scope = await scopeOf(this.db, p);
    const thread = await threadOf(this.db, p, scope, params.id);
    const [extras, messages] = await Promise.all([threadExtras(this.db, thread.id), messageMetas(this.db, p, scope, { threadId: thread.id, mailboxId: thread.mailbox_id }, this.caps)]);
    return { id: thread.id, mailboxId: thread.mailbox_id, subject: extras.subject, folderIds: extras.folderIds, messages };
  }
}
