import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Req } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { BlockedSenderDto, BlockedSenderListDto, BlockSenderDto, CreatedRuleDto, CreateRuleDto, IdParam, RuleDto, RuleInputDto, RuleListDto, RuleOrderDto } from "./rules.dto.js";
import { RulesService } from "./rules.service.js";

const write = (req: HttpRequest, json = true) => {
  if (json) assertJson(req);
  assertSameOrigin(req, "Cross-site request refused");
};

/**
 * Rules (filters) for new Inbox mail (TASK-060, ADR-079): all-of conditions, flag actions and at most one move, applied
 * by the worker once per arriving message. Everything is the caller's own; another user's rule is "not found".
 */
@ApiTags("rules")
@ApiAuth()
@Controller("rules")
export class RulesController {
  constructor(@Inject(RulesService) private readonly rules: RulesService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: RuleListDto })
  @ApiErrors("unauthenticated")
  async list(@CurrentPrincipal() p: Principal): Promise<RuleListDto> {
    return { items: await this.rules.list(p) };
  }

  /** A new rule, last in the order. `applyToExisting` queues the newest Inbox mail (≤ 1000 per mailbox) for it. */
  @Post()
  @Header("Cache-Control", "no-store")
  @ApiCreatedResponse({ type: CreatedRuleDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  create(@CurrentPrincipal() p: Principal, @Body() body: CreateRuleDto, @Req() req: HttpRequest): Promise<CreatedRuleDto> {
    write(req);
    return this.rules.create(p, body);
  }

  /** The whole order: every rule id of the caller once. */
  @Put("order")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: RuleListDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async reorder(@CurrentPrincipal() p: Principal, @Body() body: RuleOrderDto, @Req() req: HttpRequest): Promise<RuleListDto> {
    write(req);
    return { items: await this.rules.reorder(p, body.ids) };
  }

  /** Replaces the rule (conditions, actions, mailbox, on/off); its place in the order stays. */
  @Put(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: RuleDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  update(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Body() body: RuleInputDto, @Req() req: HttpRequest): Promise<RuleDto> {
    write(req);
    return this.rules.update(p, params.id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Deleted; decisions it already queued are still applied" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async remove(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Req() req: HttpRequest): Promise<void> {
    write(req, false);
    await this.rules.remove(p, params.id);
  }
}

/**
 * Blocked senders (TASK-060, ADR-079): mail whose From address (or its domain) is listed goes to Spam on arrival. The
 * From header can be forged: this is a convenience against unwanted mail, not a security control.
 */
@ApiTags("rules")
@ApiAuth()
@Controller("blocked-senders")
export class BlockedSendersController {
  constructor(@Inject(RulesService) private readonly rules: RulesService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: BlockedSenderListDto })
  @ApiErrors("unauthenticated")
  async list(@CurrentPrincipal() p: Principal): Promise<BlockedSenderListDto> {
    return { items: await this.rules.blocked(p) };
  }

  /** Idempotent: blocking a listed sender again returns the existing entry. Never one of the caller's own addresses. */
  @Post()
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: BlockedSenderDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  block(@CurrentPrincipal() p: Principal, @Body() body: BlockSenderDto, @Req() req: HttpRequest): Promise<BlockedSenderDto> {
    write(req);
    return this.rules.block(p, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Unblocked; later mail from the sender stays in the Inbox" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async remove(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Req() req: HttpRequest): Promise<void> {
    write(req, false);
    await this.rules.unblock(p, params.id);
  }
}
