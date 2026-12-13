import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { OutboxDto, OutboxIdParam, RescheduleDto, ScheduledSendListDto } from "./outbox.dto.js";
import { OutboxService } from "./outbox.service.js";

/** Send requests (TASK-019): state, and undo while the window is open; scheduled sends (TASK-065): list, new time, send now. */
@ApiTags("drafts")
@ApiAuth()
@Controller("outbox")
export class OutboxController {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  /** Načrtovano: the caller's scheduled sends waiting or being sent, and recently failed ones (TASK-065). */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: ScheduledSendListDto })
  @ApiErrors("unauthenticated")
  async scheduled(@CurrentPrincipal() p: Principal): Promise<ScheduledSendListDto> {
    return { items: await this.outbox.listScheduled(p) };
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: OutboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  get(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam): Promise<OutboxDto> {
    return this.outbox.get(p, params.id);
  }

  /** A new time for a scheduled send still waiting; 409 `expired` once its time has come, `not_scheduled` for an undo window. */
  @Patch(":id")
  @ApiOkResponse({ type: OutboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "conflict")
  reschedule(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam, @Body() body: RescheduleDto): Promise<OutboxDto> {
    return this.outbox.reschedule(p, params.id, new Date(body.sendAt));
  }

  /** Pošlji zdaj: a scheduled send still waiting goes at once. */
  @Post(":id/send-now")
  @HttpCode(200)
  @ApiOkResponse({ type: OutboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "conflict")
  sendNow(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam): Promise<OutboxDto> {
    return this.outbox.reschedule(p, params.id, "now");
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Cancelled; the draft can be edited again" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  async cancel(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam): Promise<void> {
    await this.outbox.cancel(p, params.id);
  }
}
