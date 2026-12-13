import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Res } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpResponse } from "../common/http.js";
import { DraftDto, DraftIdParam, DraftInputDto, DraftUpdateDto, ForwardDto } from "./drafts.dto.js";
import { DraftsService } from "./drafts.service.js";
import { SendDraftDto, SendResultDto } from "./outbox.dto.js";
import { OutboxService, RateLimitedError } from "./outbox.service.js";

/** Composer drafts (TASK-018). The IMAP Drafts copy follows through the worker (`mail_jobs`). */
@ApiTags("drafts")
@ApiAuth()
@Controller("drafts")
export class DraftsController {
  constructor(
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * Freezes the draft and schedules it for `now + undoSeconds` (TASK-019) or for `sendAt` (scheduled send, TASK-065);
   * exactly one of them. 429 with Retry-After over the send limit.
   */
  @Post(":id/send")
  @ApiCreatedResponse({ type: SendResultDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict", "rate_limited")
  async send(@CurrentPrincipal() p: Principal, @Param() params: DraftIdParam, @Body() body: SendDraftDto, @Res({ passthrough: true }) res: HttpResponse): Promise<SendResultDto> {
    try {
      if ((body.undoSeconds === undefined) === (body.sendAt === undefined)) throw new ApiException("validation_failed", "Request validation failed", [{ field: "sendAt", issue: "undo_seconds_or_send_at" }]);
      return await this.outbox.send(p, params.id, body.sendAt !== undefined ? { sendAt: new Date(body.sendAt) } : { undoSeconds: body.undoSeconds! });
    } catch (error) {
      if (error instanceof RateLimitedError) res.setHeader("Retry-After", String(error.retryAfter));
      throw error;
    }
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: DraftDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  get(@CurrentPrincipal() p: Principal, @Param() params: DraftIdParam): Promise<DraftDto> {
    return this.drafts.get(p, params.id);
  }

  @Post()
  @ApiCreatedResponse({ type: DraftDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  create(@CurrentPrincipal() p: Principal, @Body() body: DraftInputDto): Promise<DraftDto> {
    return this.drafts.create(p, body);
  }

  @Put(":id")
  @ApiOkResponse({ type: DraftDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  update(@CurrentPrincipal() p: Principal, @Param() params: DraftIdParam, @Body() body: DraftUpdateDto): Promise<DraftDto> {
    return this.drafts.update(p, params.id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Deleted; the IMAP copy is removed by the worker" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async remove(@CurrentPrincipal() p: Principal, @Param() params: DraftIdParam): Promise<void> {
    await this.drafts.remove(p, params.id);
  }
}

/**
 * Forward a message (TASK-018d, ADR-054): a new draft with the forwarded part and copies of the original's
 * attachments, which the worker fetches from IMAP (`attachments[].state` pending → ready | failed).
 */
@ApiTags("drafts")
@ApiAuth()
@Controller("messages")
export class ForwardController {
  constructor(@Inject(DraftsService) private readonly drafts: DraftsService) {}

  @Post(":id/forward")
  @ApiCreatedResponse({ type: DraftDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  forward(@CurrentPrincipal() p: Principal, @Param() params: DraftIdParam, @Body() body: ForwardDto): Promise<DraftDto> {
    return this.drafts.forward(p, params.id, body.timeZone);
  }
}
