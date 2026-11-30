import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Req, Res } from "@nestjs/common";
import { ApiAcceptedResponse, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { PushSettingsDto, PushTargetDto, PushTargetIdParam, PushTargetListDto, SubscribeDto, UpdatePushSettingsDto } from "./push.dto.js";
import { PushService } from "./push.service.js";
import { VAPID, type VapidRef } from "./vapid.provider.js";

const sameSite = (req: HttpRequest) => assertSameOrigin(req, "Cross-site request refused");

async function withRetryAfter<T>(res: HttpResponse, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const retryAfter = (error as { retryAfter?: number }).retryAfter;
    if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
    throw error;
  }
}

/**
 * Web Push (TASK-022-2, ADR-058): the server key, the user's notification settings and devices, a test notification.
 * Everything is the caller's own; another user's device id is "not found". Endpoints are never returned or logged.
 */
@ApiTags("push")
@ApiAuth()
@Controller("push")
export class PushController {
  private readonly push: PushService;
  constructor(@Inject(DB) db: Kysely<Database>, @Inject(VAPID) vapid: VapidRef) {
    this.push = new PushService(db, () => vapid.get());
  }

  /** The VAPID public key (null while push is not set up), "hide content" and the per-mailbox switches. */
  @Get("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: PushSettingsDto })
  @ApiErrors("unauthenticated")
  settings(@CurrentPrincipal() p: Principal): Promise<PushSettingsDto> {
    return this.push.settings(p);
  }

  @Patch("settings")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: PushSettingsDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  updateSettings(@CurrentPrincipal() p: Principal, @Body() body: UpdatePushSettingsDto, @Req() req: HttpRequest): Promise<PushSettingsDto> {
    assertJson(req);
    sameSite(req);
    return this.push.updateSettings(p, body);
  }

  /** The caller's devices with notifications on, newest first. */
  @Get("targets")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: PushTargetListDto })
  @ApiErrors("unauthenticated")
  async targets(@CurrentPrincipal() p: Principal): Promise<PushTargetListDto> {
    return { items: await this.push.targets(p) };
  }

  /**
   * Subscribe this device (the browser's `PushSubscription.toJSON()`), or refresh its keys. Only the browsers' push
   * services are accepted (400 `endpoint`/`not_allowed`). 503 while push is not set up. Up to 20 devices per user (the
   * least recently used gives way); 429 after 30 subscribe calls within an hour.
   */
  @Post("targets")
  @Header("Cache-Control", "no-store")
  @ApiCreatedResponse({ type: PushTargetDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "conflict", "rate_limited", "unavailable")
  subscribe(@CurrentPrincipal() p: Principal, @Body() body: SubscribeDto, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<PushTargetDto> {
    assertJson(req);
    sameSite(req);
    const ua = req.headers["user-agent"];
    return withRetryAfter(res, () => this.push.subscribe(p, body, typeof ua === "string" ? ua : undefined));
  }

  @Delete("targets/:id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Removed; the device gets no more notifications" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async remove(@CurrentPrincipal() p: Principal, @Param() params: PushTargetIdParam, @Req() req: HttpRequest): Promise<void> {
    sameSite(req);
    await this.push.remove(p, params.id);
  }

  /** A test notification to all the caller's devices, sent by the worker within seconds. 409 without devices; 5 per 10 min. */
  @Post("test")
  @HttpCode(202)
  @ApiAcceptedResponse({ description: "Queued" })
  @ApiErrors("unauthenticated", "forbidden", "conflict", "rate_limited", "unavailable")
  async test(@CurrentPrincipal() p: Principal, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<void> {
    sameSite(req);
    await withRetryAfter(res, () => this.push.test(p));
  }
}
