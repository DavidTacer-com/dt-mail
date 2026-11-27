import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { DraftDto, DraftIdParam, DraftInputDto, DraftUpdateDto } from "./drafts.dto.js";
import { DraftsService } from "./drafts.service.js";

/** Composer drafts (TASK-018). The IMAP Drafts copy follows through the worker (`mail_jobs`). */
@ApiTags("drafts")
@ApiAuth()
@Controller("drafts")
export class DraftsController {
  constructor(@Inject(DraftsService) private readonly drafts: DraftsService) {}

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
