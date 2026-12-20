import { Body, Controller, Get, Header, HttpCode, Inject, Post, Put, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { AiPingDto, AiSettingsDto, AiTestDto, AiTestResultDto, UpdateAiSettingsDto } from "./ai.dto.js";
import { AiSettingsService } from "./ai-settings.service.js";
import { AiGateway } from "./gateway.js";
import { sendAiStream, SSE_DESCRIPTION } from "./sse.js";

export const sameSite = (req: HttpRequest) => assertSameOrigin(req, "Cross-site request refused");

export async function withRetryAfter<T>(res: HttpResponse, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const retryAfter = (error as { retryAfter?: number }).retryAfter;
    if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
    throw error;
  }
}

const PING_INSTRUCTIONS = "Answer with one short, friendly sentence that confirms the AI connection works. Use the language of the user's message.";

/**
 * AI settings, key check and the first streamed call (TASK-026-2, ADR-014/059). The caller's own settings only; a key is
 * never returned or logged. Every model call goes through `AiGateway`.
 */
@ApiTags("ai")
@ApiAuth()
@Controller("ai")
export class AiController {
  private readonly settings: AiSettingsService;
  constructor(
    @Inject(DB) db: Kysely<Database>,
    @Inject(VAULT) vault: VaultRef,
    @Inject(AiGateway) private readonly gateway: AiGateway,
  ) {
    this.settings = new AiSettingsService(db, vault, gateway);
  }

  /** Mode (effective and the caller's own choice), provider, key as "Anthropic ••••last4", managed plan, this month's usage. */
  @Get("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: AiSettingsDto })
  @ApiErrors("unauthenticated")
  get(@CurrentPrincipal() p: Principal): Promise<AiSettingsDto> {
    return this.settings.settings(p);
  }

  /**
   * Change the mode and/or the own key. A new key is checked with the provider first (422 `ai_key_invalid`, nothing stored),
   * then sealed in the vault. `byok` without any key and `managed` without the plan: 400 (`mode`/`no_key`,
   * `managed_not_allowed`). Key checks: 10 per hour (429).
   */
  @Put("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: AiSettingsDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "ai_key_invalid", "rate_limited", "ai_provider_error", "unavailable")
  update(@CurrentPrincipal() p: Principal, @Body() body: UpdateAiSettingsDto, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<AiSettingsDto> {
    assertJson(req);
    sameSite(req);
    return withRetryAfter(res, () => this.settings.update(p, body));
  }

  /** Check the stored key (own, else the organisation's) or one in the body, with a call that uses no tokens. 409 without a key. */
  @Post("test")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: AiTestResultDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "conflict", "ai_key_invalid", "rate_limited", "ai_provider_error", "unavailable")
  test(@CurrentPrincipal() p: Principal, @Body() body: AiTestDto, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<AiTestResultDto> {
    assertJson(req);
    sameSite(req);
    return withRetryAfter(res, () => this.settings.test(p, body.apiKey, { ...(body.provider ? { provider: body.provider } : {}), ...(body.baseUrl !== undefined ? { baseUrl: body.baseUrl } : {}) }));
  }

  /** A short streamed answer through the gateway with the caller's mode (the "try it" of the settings screen). Metered as `ping`. */
  @Post("ping")
  @ApiOkResponse({ description: SSE_DESCRIPTION, content: { "text/event-stream": { schema: { type: "string" } } } })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "ai_off", "ai_quota_exceeded", "rate_limited", "unavailable")
  async ping(@CurrentPrincipal() p: Principal, @Body() body: AiPingDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertJson(req);
    sameSite(req);
    await withRetryAfter(res, () =>
      sendAiStream(req, res, (signal) => this.gateway.start(p, { feature: "ping", modelClass: body.modelClass ?? "fast", instructions: PING_INSTRUCTIONS, prompt: "Pozdravljen!", maxTokens: 200 }, signal)),
    );
  }
}
