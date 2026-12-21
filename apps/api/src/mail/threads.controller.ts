import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { ApiPage, type Page } from "../common/page.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { DB } from "../db/db.module.js";
import { IdParam, ThreadDetailDto, ThreadListQueryDto, ThreadSummaryDto } from "./mail.dto.js";
import { ThreadActionsBodyDto, ThreadActionsResponseDto, ThreadCountDto, ThreadCountQueryDto, ViewActionBodyDto, ViewActionResponseDto } from "./actions.dto.js";
import { MailActions } from "./actions.service.js";
import { countThreads, listThreads, messageMetas, scopeOf, summariesByIds, threadExtras, threadOf } from "./mail.queries.js";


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
    const outcome = await this.actions.onThreads(p, body.action, body.threadIds, body.undoToken, body.folderId, body.view, body.messageIds, body.until);
    const scope = await scopeOf(this.db, p);
    return { items: await summariesByIds(this.db, p, scope, outcome.threadIds), undo: outcome.undo };
  }

  /**
   * Read or unread on every thread of a view (TASK-045, ADR-069): the filters of `GET /threads` (view, `folderId`,
   * `mailboxId` or `domain` or all, `unread`) instead of ids, for "select all" and "mark all as read". Only mail the cache
   * had at `before` (the `asOf` of `GET /threads/count`, at most now) changes; later mail stays as it is. Done in short
   * transactions of 500 threads, each visible at once (change records, realtime); IMAP follows through the worker's
   * flag write-back. Only the caller's own mailboxes; a foreign mailbox, domain or folder is 404. Sending it again
   * finishes an interrupted run. No undo.
   */
  @Post("actions/all")
  @HttpCode(200)
  @ApiOkResponse({ type: ViewActionResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async actOnView(@CurrentPrincipal() p: Principal, @Body() body: ViewActionBodyDto): Promise<ViewActionResponseDto> {
    const { action, before, ...q } = body;
    return this.actions.onView(p, action, q, before);
  }

  /** How many threads `GET /threads` lists with these filters (all pages), how many have unread mail, and as of when. */
  @Get("count")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: ThreadCountDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async count(@CurrentPrincipal() p: Principal, @Query() q: ThreadCountQueryDto): Promise<ThreadCountDto> {
    return countThreads(this.db, p, q);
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
    return listThreads(this.db, p, q);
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
    return { id: thread.id, mailboxId: thread.mailbox_id, subject: extras.subject, folderIds: extras.folderIds, snoozedUntil: thread.snoozed_until?.toISOString() ?? null, wokeAt: extras.wokeAt, messages };
  }
}
