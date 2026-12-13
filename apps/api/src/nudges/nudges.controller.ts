import { Body, Controller, Get, Header, HttpCode, Inject, Param, Put, Query, Req } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { dismissNudges, nudgeGone, sql, type Database, type Kysely } from "@dt-mail/db";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { IdParam } from "../mail/mail.dto.js";
import { notFound, scopeMailboxes, scopeOf, summaries, THREAD_COLUMNS } from "../mail/mail.queries.js";
import { NUDGES_MAX, NudgeListDto, NudgeListQueryDto, NudgeSettingsDto } from "./nudges.dto.js";

const sameSite = (req: HttpRequest) => assertSameOrigin(req, "Cross-site request refused");

/**
 * Reply reminders (TASK-064, ADR-082): conversations the user wrote last and nobody answered within the chosen days come
 * back to the top of the Inbox. The worker decides which messages get one (once each); this lists, dismisses and sets
 * the days. Everything is the caller's own; another user's id is 404.
 */
@ApiTags("nudges")
@ApiAuth()
@Controller("nudges")
export class NudgesController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /**
   * The caller's active reminders, newest first (at most 20), each with the conversation's summary: only while the
   * user's message is still the newest of the conversation and none of it is in Trash or Spam (checked now, not only by
   * the worker), and while reminders are on. `mailboxId` or `domain` limit it like `GET /threads`.
   */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: NudgeListDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async list(@CurrentPrincipal() p: Principal, @Query() q: NudgeListQueryDto): Promise<NudgeListDto> {
    const scope = await scopeOf(this.db, p);
    const mailboxIds = scopeMailboxes(scope, q);
    if (!mailboxIds.length) return { items: [] };
    const rows = await this.db
      .selectFrom("reply_nudges as n")
      .innerJoin("users as u", "u.id", "n.user_id")
      .innerJoin("messages as m", "m.id", "n.message_id")
      .innerJoin("threads as t", (j) => j.onRef("t.id", "=", "m.thread_id").onRef("t.mailbox_id", "=", "m.mailbox_id"))
      .select([...THREAD_COLUMNS, "n.id as nudge_id", "n.message_id", "n.sent_at", "n.due_at"])
      .where("n.tenant_id", "=", p.tenantId)
      .where("n.user_id", "=", p.userId)
      .where("n.state", "=", "active")
      .where("n.mailbox_id", "in", mailboxIds)
      .where("u.nudge_days", ">", 0)
      .where(sql<boolean>`not ${nudgeGone("m")}`)
      .orderBy("n.due_at", "desc")
      .orderBy("n.id", "desc")
      .limit(NUDGES_MAX)
      .execute();
    const threads = await summaries(this.db, scope, rows);
    return {
      items: rows.map((r, i) => ({ id: r.nudge_id, messageId: r.message_id, sentAt: r.sent_at.toISOString(), dueAt: r.due_at.toISOString(), thread: threads[i]! })),
    };
  }

  /** Closes a reminder for good (that message never gets another one). Idempotent; 404 when it is not the caller's. */
  @Put(":id/dismissal")
  @HttpCode(204)
  @Header("Cache-Control", "no-store")
  @ApiNoContentResponse({ description: "Dismissed" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async dismiss(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Req() req: HttpRequest): Promise<void> {
    sameSite(req);
    const own = await this.db.selectFrom("reply_nudges").select("id").where("id", "=", params.id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).executeTakeFirst();
    if (!own) throw notFound("Nudge");
    await dismissNudges(this.db, p, { nudgeId: own.id });
  }

  @Get("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: NudgeSettingsDto })
  @ApiErrors("unauthenticated")
  async settings(@CurrentPrincipal() p: Principal): Promise<NudgeSettingsDto> {
    const u = await this.db.selectFrom("users").select("nudge_days").where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).executeTakeFirstOrThrow();
    return { days: u.nudge_days as NudgeSettingsDto["days"] };
  }

  /** Days without an answer before a reminder (2, 3, 5 or 7), or 0 = off; off clears the reminders shown now. */
  @Put("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: NudgeSettingsDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async updateSettings(@CurrentPrincipal() p: Principal, @Body() body: NudgeSettingsDto, @Req() req: HttpRequest): Promise<NudgeSettingsDto> {
    assertJson(req);
    sameSite(req);
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable("users").set({ nudge_days: body.days, updated_at: new Date() }).where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).execute();
      if (body.days === 0) await dismissNudges(trx, p, "all", "cleared");
    });
    return { days: body.days };
  }
}
