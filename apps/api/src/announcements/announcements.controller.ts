import { Controller, Get, Header, HttpCode, Inject, Param, Put, Req } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { AnnouncementIdParam, DismissedAnnouncementsDto, MAX_DISMISSALS } from "./announcements.dto.js";

/**
 * Announcements (TASK-052, ADR-073): the web code defines them, the api only remembers per user which ones were closed,
 * so a closed announcement never comes back on any device. Everything is the caller's own.
 */
@ApiTags("announcements")
@ApiAuth()
@Controller("announcements")
export class AnnouncementsController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  @Get("dismissed")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: DismissedAnnouncementsDto })
  @ApiErrors("unauthenticated")
  async dismissed(@CurrentPrincipal() p: Principal): Promise<DismissedAnnouncementsDto> {
    const rows = await this.db.selectFrom("announcement_dismissals").select("announcement_id").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).orderBy("dismissed_at").orderBy("announcement_id").execute();
    return { ids: rows.map((r) => r.announcement_id) };
  }

  /** Idempotent: closing it again changes nothing (the first time stays). */
  @Put(":id/dismissal")
  @HttpCode(204)
  @Header("Cache-Control", "no-store")
  @ApiNoContentResponse({ description: "Closed for this user" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async dismiss(@CurrentPrincipal() p: Principal, @Param() params: AnnouncementIdParam, @Req() req: HttpRequest): Promise<void> {
    assertSameOrigin(req, "Cross-site request refused");
    await this.db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto("announcement_dismissals")
        .values({ tenant_id: p.tenantId, user_id: p.userId, announcement_id: params.id })
        .onConflict((oc) => oc.columns(["user_id", "announcement_id"]).doNothing())
        .returning("announcement_id")
        .executeTakeFirst();
      if (!inserted) return;
      const { n } = await trx.selectFrom("announcement_dismissals").select(sql<string>`count(*)`.as("n")).where("user_id", "=", p.userId).executeTakeFirstOrThrow();
      if (Number(n) > MAX_DISMISSALS) throw new ApiException("validation_failed", "Too many announcements", [{ field: "id", issue: "too_many" }]);
    });
  }
}
