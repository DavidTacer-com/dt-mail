import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import { ApiExcludeController, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { authorizationServerMetadata, MCP_PATH, originFromHost, protectedResourceMetadata } from "@dt-mail/core";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, Public, type Principal } from "../auth/principal.js";
import { ipKey } from "../auth/rate-limit.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { TenantResolver } from "../tenant/tenant.js";
import { AppSendListDto, AppSendSettingDto, ConnectedAppIdParam, ConnectedAppListDto, ConnectedAppScopeParam, OauthDecisionDto, OauthDecisionResponseDto, OauthRequestDto, OauthRequestIdParam } from "./oauth.dto.js";
import { OauthError, OauthService } from "./oauth.service.js";
import { WindowLimit } from "./window-limit.js";
import type { OauthScope } from "@dt-mail/core";
import type { Database, Kysely } from "@dt-mail/db";
import { DB } from "../db/db.module.js";
import { listAppSends } from "../mcp/app-sends.js";

// TASK-042-1 (ADR-068). Two controllers: the OAuth protocol endpoints (public, RFC formats, outside OpenAPI) and the
// app's own endpoints for the consent page and the connected-apps list (session, OpenAPI). Nothing here logs a token,
// code, client name, address or redirect URI.

type Req = HttpRequest & { ip?: string; body?: unknown };

function originOf(req: HttpRequest): string {
  const origin = originFromHost(req.headers.host);
  if (!origin) throw new ApiException("validation_failed", "Host header required");
  return origin;
}

function sendOauthError(res: HttpResponse, e: OauthError): void {
  res.status(e.status);
  res.setHeader("Cache-Control", "no-store");
  res.json({ error: e.error, error_description: e.description });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** An authorization request we cannot send back to the client (unknown client or redirect URI): a plain page. */
function errorPage(res: HttpResponse, e: OauthError): void {
  res.status(400);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.end(
    `<!doctype html><html lang="sl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DT Mail</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>Povezave ni mogoče odobriti</h1>` +
      `<p>Aplikacija je poslala neveljavno zahtevo. / The app sent an invalid request.</p><p><code>${esc(e.error)}: ${esc(e.description)}</code></p></body></html>`,
  );
}

const ipOf = (req: Req) => ipKey(req.ip ?? req.socket.remoteAddress ?? "unknown");

@ApiExcludeController()
@Controller("oauth")
export class OauthProtocolController {
  private readonly authorizeLimit = new WindowLimit(60, 60_000);
  private readonly tokenLimit = new WindowLimit(30, 60_000);
  private readonly revokeLimit = new WindowLimit(30, 60_000);

  constructor(
    @Inject(OauthService) private readonly oauth: OauthService,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
  ) {}

  /** RFC 9728 document of the MCP endpoint (also served by the web app at `/.well-known/oauth-protected-resource/api/mcp`). */
  @Public()
  @Get("metadata/protected-resource")
  @Header("Cache-Control", "public, max-age=3600")
  async protectedResource(@Req() req: Req) {
    await this.tenants.forRequest(req);
    return protectedResourceMetadata(originOf(req));
  }

  /** RFC 8414 document (also at `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` on the web). */
  @Public()
  @Get("metadata/authorization-server")
  @Header("Cache-Control", "public, max-age=3600")
  async authorizationServer(@Req() req: Req) {
    await this.tenants.forRequest(req);
    return authorizationServerMetadata(originOf(req));
  }

  /** RFC 7591 dynamic client registration (public clients only). */
  @Public()
  @Post("register")
  async register(@Req() req: Req, @Body() body: unknown, @Res() res: HttpResponse): Promise<void> {
    try {
      const tenantId = await this.tenants.forRequest(req);
      const c = await this.oauth.register(tenantId, ipOf(req), body);
      res.status(201);
      res.setHeader("Cache-Control", "no-store");
      res.json({
        client_id: c.client_id,
        client_id_issued_at: Math.floor(c.created_at.getTime() / 1000),
        ...(c.client_name ? { client_name: c.client_name } : {}),
        redirect_uris: c.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: c.application_type,
      });
    } catch (e) {
      if (e instanceof OauthError) return sendOauthError(res, e);
      throw e;
    }
  }

  /** Authorization endpoint: validates, stores the request, sends the browser to the consent page. */
  @Public()
  @Get("authorize")
  async authorize(@Req() req: Req, @Query() query: Record<string, unknown>, @Res() res: HttpResponse): Promise<void> {
    const wait = this.authorizeLimit.hit(ipOf(req));
    if (wait) return errorPage(res, new OauthError("temporarily_unavailable", `too many requests, retry in ${wait} s`));
    const origin = originOf(req);
    try {
      const tenantId = await this.tenants.forRequest(req);
      const r = await this.oauth.authorize(tenantId, origin, query);
      res.status(302);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Location", "redirect" in r ? r.redirect : `${origin}/oauth/consent?r=${r.requestId}`);
      res.end();
    } catch (e) {
      if (e instanceof OauthError) return errorPage(res, e);
      throw e;
    }
  }

  /** Token endpoint: authorization_code (PKCE) and refresh_token (rotating). Form-encoded per RFC 6749; JSON accepted. */
  @Public()
  @Post("token")
  async token(@Req() req: Req, @Body() body: unknown, @Res() res: HttpResponse): Promise<void> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const wait = this.tokenLimit.hit(`${ipOf(req)}|${typeof b.client_id === "string" ? b.client_id.slice(0, 200) : ""}`);
    try {
      if (wait) {
        res.setHeader("Retry-After", String(wait));
        throw new OauthError("temporarily_unavailable", "too many token requests", 429);
      }
      const tenantId = await this.tenants.forRequest(req);
      const tokens = await this.oauth.token(tenantId, originOf(req), b);
      res.status(200);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      res.json(tokens);
    } catch (e) {
      if (e instanceof OauthError) return sendOauthError(res, e);
      throw e;
    }
  }

  /** RFC 7009 revocation; always 200 for a well-formed request. */
  @Public()
  @Post("revoke")
  async revoke(@Req() req: Req, @Body() body: unknown, @Res() res: HttpResponse): Promise<void> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const wait = this.revokeLimit.hit(ipOf(req));
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return sendOauthError(res, new OauthError("temporarily_unavailable", "too many requests", 429));
    }
    const tenantId = await this.tenants.forRequest(req);
    await this.oauth.revoke(tenantId, b.token);
    res.status(200);
    res.setHeader("Cache-Control", "no-store");
    res.json({});
  }
}

/** Only the web session decides consent: a bearer (native or MCP) token must not approve another client. */
function assertCookie(p: Principal): void {
  if (p.via !== "cookie") throw new ApiException("forbidden", "Consent needs the web session");
}

@ApiTags("connected-apps")
@Controller()
export class ConnectedAppsController {
  constructor(
    @Inject(OauthService) private readonly oauth: OauthService,
    @Inject(DB) private readonly db: Kysely<Database>,
  ) {}

  /** What the consent page shows. The first signed-in user who opens a request owns it; for anyone else it is 404. */
  @Get("oauth/requests/:id")
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: OauthRequestDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async request(@CurrentPrincipal() p: Principal, @Param() params: OauthRequestIdParam): Promise<OauthRequestDto> {
    assertCookie(p);
    const r = await this.oauth.pending(p.tenantId, p.userId, params.id);
    if (!r) throw new ApiException("not_found", "Authorization request not found or expired");
    return { ...r, clientRegisteredAt: r.clientRegisteredAt.toISOString(), expiresAt: r.expiresAt.toISOString() };
  }

  /** Approve or deny. Single use; the answer says where to send the browser (the client's redirect URI). */
  @Post("oauth/requests/:id/decision")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: OauthDecisionResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async decide(@CurrentPrincipal() p: Principal, @Param() params: OauthRequestIdParam, @Body() body: OauthDecisionDto, @Req() req: HttpRequest): Promise<OauthDecisionResponseDto> {
    assertCookie(p);
    try {
      const to = await this.oauth.decide(p.tenantId, p.userId, originOf(req), params.id, body.approve, body.scopes);
      if (!to) throw new ApiException("not_found", "Authorization request not found or expired");
      return { redirectTo: to };
    } catch (e) {
      if (e instanceof OauthError) throw new ApiException("validation_failed", e.description, [{ field: "scopes", issue: e.error }]);
      throw e;
    }
  }

  /** The caller's connected apps (active grants), newest first, and the connector URL. */
  @Get("connected-apps")
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: ConnectedAppListDto })
  @ApiErrors("unauthenticated")
  async list(@CurrentPrincipal() p: Principal, @Req() req: HttpRequest): Promise<ConnectedAppListDto> {
    const items = await this.oauth.connectedApps(p.tenantId, p.userId);
    return {
      items: items.map((a) => ({ ...a, createdAt: a.createdAt.toISOString(), lastUsedAt: a.lastUsedAt?.toISOString() ?? null })),
      connectorUrl: `${originOf(req)}${MCP_PATH}`,
      sendEnabled: await this.oauth.sendEnabled(p.tenantId, p.userId),
    };
  }

  /** The account switch "Dovoli povezanim aplikacijam pošiljanje" (ADR-076); off cancels app sends still waiting. */
  @Put("connected-apps/send")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Saved" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async setSend(@CurrentPrincipal() p: Principal, @Body() body: AppSendSettingDto): Promise<void> {
    await this.oauth.setSendEnabled(p.tenantId, p.userId, body.enabled);
  }

  /** Sends connected apps asked for that are still in their undo window (cancel one with `DELETE /outbox/{id}`). */
  @Get("connected-apps/sends")
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: AppSendListDto })
  @ApiErrors("unauthenticated")
  async sends(@CurrentPrincipal() p: Principal): Promise<AppSendListDto> {
    return { items: await listAppSends(this.db, p) };
  }

  /** Takes one permission (not mail.read) away from a connected app; removing mail.send cancels its waiting sends. */
  @Delete("connected-apps/:id/scopes/:scope")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Removed" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async removeScope(@CurrentPrincipal() p: Principal, @Param() params: ConnectedAppScopeParam): Promise<void> {
    if (!(await this.oauth.removeScope(p.tenantId, p.userId, params.id, params.scope as OauthScope))) throw new ApiException("not_found", "Connected app or permission not found");
  }

  /** Revokes a connected app: its tokens stop working at the next request. */
  @Delete("connected-apps/:id")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Revoked" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async revoke(@CurrentPrincipal() p: Principal, @Param() params: ConnectedAppIdParam): Promise<void> {
    if (!(await this.oauth.revokeApp(p.tenantId, p.userId, params.id))) throw new ApiException("not_found", "Connected app not found");
  }
}
