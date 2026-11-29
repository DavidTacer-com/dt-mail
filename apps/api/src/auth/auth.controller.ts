import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { DB } from "../db/db.module.js";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiException, ApiErrors } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { TenantResolver } from "../tenant/tenant.js";
import { ApiAuth } from "./auth.guard.js";
import { sql } from "@dt-mail/db";
import { DeviceIdParam, DeviceListDto, MeDto, NativeSignInDto, NativeSignInResponseDto, RefreshDto, SignInDto, SignInResponseDto, TokenPairDto } from "./auth.dto.js";
import type { IssuedTokens } from "./sign-in.service.js";
import { CurrentPrincipal, Public, type Principal } from "./principal.js";
import { SignInService } from "./sign-in.service.js";
import { clearedSessionCookie, cookieValues, csrfTokenOf, SESSION_COOKIE, SESSION_MAX_MS, sessionCookie, tokenHash } from "./tokens.js";
import { hostOf } from "../tenant/tenant.js";

/**
 * Login CSRF guard: a cross-site page must not be able to sign the browser in to another account. Only JSON bodies
 * (a form cannot send them without a CORS preflight, and CORS is off), and no cross-site Origin / Sec-Fetch-Site.
 */
export function assertJson(req: HttpRequest): void {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") throw new ApiException("validation_failed", "Content-Type must be application/json", [{ field: "Content-Type", issue: "unsupported" }]);
}

export function assertSameSiteJson(req: HttpRequest): void {
  assertJson(req);
  assertSameOrigin(req, "Cross-site sign-in refused");
}

/** No cross-site `Sec-Fetch-Site` and, when an `Origin` is sent, the request's own host (native clients send neither). */
export function assertSameOrigin(req: HttpRequest, message: string): void {
  if (req.headers["sec-fetch-site"] === "cross-site") throw new ApiException("forbidden", message);
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "null") {
    const originHost = URL.canParse(origin) ? new URL(origin).host.toLowerCase() : "";
    if (!originHost) throw new ApiException("forbidden", message);
    if (originHost.replace(/:\d+$/, "") !== hostOf(req)) throw new ApiException("forbidden", message);
  } else if (origin === "null") {
    throw new ApiException("forbidden", message);
  }
}

@ApiTags("auth")
@Controller()
export class AuthController {
  constructor(
    @Inject(SignInService) private readonly signIns: SignInService,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
    @Inject(DB) private readonly db: Kysely<Database>,
  ) {}

  /** Sign in with the mailbox address and password (ADR-012). Sets the `__Host-dt_session` cookie. */
  @Public()
  @Post("auth/sign-in")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SignInResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "rate_limited", "unavailable")
  async signIn(@Body() body: SignInDto, @Req() req: HttpRequest & { ip?: string }, @Res({ passthrough: true }) res: HttpResponse): Promise<SignInResponseDto> {
    assertSameSiteJson(req);
    const tenantId = await this.tenants.forRequest(req);
    try {
      const r = await this.signIns.signIn({
        client: { kind: "web" },
        tenantId,
        email: body.email,
        password: body.password,
        deviceName: body.deviceName ?? "Web browser",
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
        ip: req.ip ?? req.socket.remoteAddress ?? "unknown",
      });
      const cookie = r.tokens.cookie!;
      res.setHeader("Set-Cookie", sessionCookie(cookie, SESSION_MAX_MS));
      return { userId: r.userId, mailboxId: r.mailboxId, created: r.created, csrfToken: csrfTokenOf(cookie) };
    } catch (error) {
      const retryAfter = (error as { retryAfter?: number }).retryAfter;
      if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
      throw error;
    }
  }

  /** Sign-in for native and desktop clients (ADR-013): tokens in the body, no cookie. Same rules and limits. */
  @Public()
  @Post("auth/token")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: NativeSignInResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "rate_limited", "unavailable")
  async token(@Body() body: NativeSignInDto, @Req() req: HttpRequest & { ip?: string }, @Res({ passthrough: true }) res: HttpResponse): Promise<NativeSignInResponseDto> {
    // Tokens come back in the body, which another site cannot read (no CORS): JSON is enough, no Origin check.
    assertJson(req);
    const tenantId = await this.tenants.forRequest(req);
    try {
      const r = await this.signIns.signIn({
        client: { kind: "native", platform: body.platform },
        tenantId,
        email: body.email,
        password: body.password,
        deviceName: body.deviceName ?? body.platform,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
        ip: req.ip ?? req.socket.remoteAddress ?? "unknown",
      });
      return { userId: r.userId, mailboxId: r.mailboxId, deviceId: r.deviceId, created: r.created, ...pair(r.tokens) };
    } catch (error) {
      const retryAfter = (error as { retryAfter?: number }).retryAfter;
      if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
      throw error;
    }
  }

  /** Rotates a refresh token: a new pair; the old refresh token is spent (reuse revokes the device). */
  @Public()
  @Post("auth/refresh")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: TokenPairDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async refresh(@Body() body: RefreshDto, @Req() req: HttpRequest): Promise<TokenPairDto> {
    assertJson(req);
    const tenantId = await this.tenants.forRequest(req);
    const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
    return pair(await this.signIns.refresh(tenantId, body.refreshToken, ua));
  }

  @Get("devices")
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: DeviceListDto })
  @ApiErrors("unauthenticated")
  async devices(@CurrentPrincipal() p: Principal): Promise<DeviceListDto> {
    const rows = await this.db
      .selectFrom("devices")
      .select(["id", "name", "platform", "created_at", "last_seen_at"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("revoked_at", "is", null)
      // Only devices with a token that can still be used.
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("sessions")
            .select(sql`1`.as("one"))
            .whereRef("sessions.device_id", "=", "devices.id")
            .where("sessions.revoked_at", "is", null)
            .where("sessions.expires_at", ">", sql<Date>`now()`),
        ),
      )
      .orderBy("last_seen_at", "desc")
      .execute();
    return {
      items: rows.map((d) => ({ id: d.id, name: d.name, platform: d.platform, createdAt: d.created_at.toISOString(), lastSeenAt: d.last_seen_at.toISOString(), current: d.id === p.deviceId })),
    };
  }

  /** Signs a device out everywhere (its cookie or access and refresh tokens). Revoking the current one = sign-out. */
  @Delete("devices/:id")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Device revoked" })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async revokeDevice(@CurrentPrincipal() p: Principal, @Param() params: DeviceIdParam, @Res({ passthrough: true }) res: HttpResponse): Promise<void> {
    if (!(await this.signIns.revokeDevice(p.tenantId, p.userId, params.id))) throw new ApiException("not_found", "Device not found");
    if (params.id === p.deviceId && p.via === "cookie") res.setHeader("Set-Cookie", clearedSessionCookie());
  }

  @Post("auth/sign-out")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Session revoked; cookie cleared" })
  @ApiErrors("unauthenticated", "forbidden")
  async signOut(@CurrentPrincipal() p: Principal, @Res({ passthrough: true }) res: HttpResponse): Promise<void> {
    // The whole device: for a native client that also spends its refresh token.
    if (p.deviceId) await this.signIns.revokeDevice(p.tenantId, p.userId, p.deviceId);
    else if (p.sessionId) await this.signIns.signOut(p.tenantId, p.userId, p.sessionId);
    if (p.via === "cookie") res.setHeader("Set-Cookie", clearedSessionCookie());
  }

  @Get("me")
  @Header("Cache-Control", "no-store")
  @ApiAuth()
  @ApiOkResponse({ type: MeDto })
  @ApiErrors("unauthenticated")
  async me(@CurrentPrincipal() p: Principal, @Req() req: HttpRequest): Promise<MeDto> {
    const user = await this.db
      .selectFrom("users")
      .select(["locale", "primary_mailbox_id"])
      .where("id", "=", p.userId)
      .where("tenant_id", "=", p.tenantId)
      .executeTakeFirstOrThrow();
    const tenant = await this.db.selectFrom("tenants").select(["id", "name", "theme"]).where("id", "=", p.tenantId).executeTakeFirstOrThrow();
    const mailboxes = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "status", "display_name"])
      .where("user_id", "=", p.userId)
      .where("tenant_id", "=", p.tenantId)
      .where("status", "<>", "removing")
      .orderBy("created_at")
      .execute();
    // The cookie this session was found by (several of that name can arrive).
    const session = p.sessionId
      ? await this.db.selectFrom("sessions").select("token_hash").where("id", "=", p.sessionId).executeTakeFirst()
      : undefined;
    const token = session ? cookieValues(req.headers.cookie, SESSION_COOKIE).find((t) => tokenHash(t).equals(session.token_hash)) : undefined;
    const primary = mailboxes.find((m) => m.id === user.primary_mailbox_id);
    return {
      user: { id: p.userId, name: primary?.display_name ?? null, email: primary?.address ?? null, locale: user.locale },
      tenant: { id: tenant.id, name: tenant.name, theme: publicTheme(tenant.theme) },
      userId: p.userId,
      tenantId: p.tenantId,
      locale: user.locale,
      csrfToken: token ? csrfTokenOf(token) : null,
      mailboxes: mailboxes.map((m) => ({ id: m.id, address: m.address, status: m.status === "auth_failed" ? "auth_failed" : "active", primary: m.id === user.primary_mailbox_id })),
    };
  }
}

function pair(t: IssuedTokens): TokenPairDto {
  return { accessToken: t.access!.token, accessExpiresAt: t.access!.expiresAt.toISOString(), refreshToken: t.refresh!.token, refreshExpiresAt: t.refresh!.expiresAt.toISOString() };
}

const TOKEN_NAME = /^[a-z][a-z0-9-]{0,63}$/;
// CSS values only: colours, lengths, font stacks. No `;`, braces, `url(`, quotes, backslashes or angle brackets.
const TOKEN_VALUE = /^[A-Za-z0-9 #.,%()-]{1,100}$/;
// Characters a logo URL may contain: no quotes, parentheses, braces, semicolons, backslashes, spaces or backticks, so
// it cannot break out of an attribute or a CSS url() even if a client misuses it.
const URL_SAFE = /^[A-Za-z0-9\-._~:/?#[\]@!$&*+,=%]+$/;

function balanced(v: string): boolean {
  let depth = 0;
  for (const ch of v) {
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** https URL (normalized) or a path on this host (never `//` or `/\`, which browsers read as another host). */
export function safeLogoUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048 || !URL_SAFE.test(raw)) return null;
  if (raw.startsWith("/")) return /^\/(?![/\\])/.test(raw) ? raw : null;
  if (!URL.canParse(raw)) return null;
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password) return null;
  return URL_SAFE.test(u.href) ? u.href : null;
}

/**
 * The tenant theme as clients may apply it (white-label, ADR-006): a logo URL and design token overrides. Anything
 * else in `tenants.theme` stays server-side; invalid entries are dropped, not echoed. Clients use the logo only as an
 * <img src> and set tokens with `style.setProperty("--" + name, value)`, never by building CSS text.
 */
export function publicTheme(theme: unknown): { logoUrl: string | null; tokens: Record<string, string> } {
  const t = theme && typeof theme === "object" && !Array.isArray(theme) ? (theme as Record<string, unknown>) : {};
  const tokens: Record<string, string> = {};
  const raw = t.tokens && typeof t.tokens === "object" && !Array.isArray(t.tokens) ? (t.tokens as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(raw).slice(0, 200)) {
    if (TOKEN_NAME.test(k) && typeof v === "string" && TOKEN_VALUE.test(v) && balanced(v) && !/url\(|expression\(/i.test(v)) tokens[k] = v;
  }
  return { logoUrl: safeLogoUrl(t.logoUrl), tokens };
}
