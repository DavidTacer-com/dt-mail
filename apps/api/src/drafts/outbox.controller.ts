import { Controller, Delete, Get, Header, HttpCode, Inject, Param } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { OutboxDto, OutboxIdParam } from "./outbox.dto.js";
import { OutboxService } from "./outbox.service.js";

/** Send requests (TASK-019): state, and undo while the window is open. */
@ApiTags("drafts")
@ApiAuth()
@Controller("outbox")
export class OutboxController {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: OutboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  get(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam): Promise<OutboxDto> {
    return this.outbox.get(p, params.id);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Cancelled; the draft can be edited again" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  async cancel(@CurrentPrincipal() p: Principal, @Param() params: OutboxIdParam): Promise<void> {
    await this.outbox.cancel(p, params.id);
  }
}
