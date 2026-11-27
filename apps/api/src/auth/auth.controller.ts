import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { DB } from "../db/db.module.js";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiException, ApiErrors } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { TenantResolver } from "../tenant/tenant.js";
import { ApiAuth } from "./auth.guard.js";
import { MeDto, SignInDto, SignInResponseDto } from "./auth.dto.js";
import { CurrentPrincipal, Public, type Principal } from "./principal.js";
import { SignInService } from "./sign-in.service.js";
import { clearedSessionCookie, cookieValue, csrfTokenOf, SESSION_COOKIE, SESSION_MAX_MS, sessionCookie } from "./tokens.js";

@ApiTags("auth")
@Controller()
export class AuthController {
  constructor(
    @Inject(SignInService) private readonly signIns: SignInService,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
    @Inject(DB) private readonly db: Kysely<Database>,
  ) {}

  /** Sign in with the mailbox address and password (ADR-012). Sets the `dt_session` cookie. */
  @Public()
  @Post("auth/sign-in")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SignInResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "rate_limited", "unavailable")
  async signIn(@Body() body: SignInDto, @Req() req: HttpRequest & { ip?: string }, @Res({ passthrough: true }) res: HttpResponse): Promise<SignInResponseDto> {
    const tenantId = await this.tenants.forRequest(req);
    try {
      const r = await this.signIns.signIn({
        tenantId,
        email: body.email,
        password: body.password,
        deviceName: body.deviceName ?? "Web browser",
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
        ip: req.ip ?? req.socket.remoteAddress ?? "unknown",
      });
      res.setHeader("Set-Cookie", sessionCookie(r.token, SESSION_MAX_MS));
      return { userId: r.userId, mailboxId: r.mailboxId, created: r.created, csrfToken: csrfTokenOf(r.token) };
    } catch (error) {
      const retryAfter = (error as { retryAfter?: number }).retryAfter;
      if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
      throw error;
    }
  }

  @Post("auth/sign-out")
  @HttpCode(204)
  @ApiAuth()
  @ApiNoContentResponse({ description: "Session revoked; cookie cleared" })
  @ApiErrors("unauthenticated", "forbidden")
  async signOut(@CurrentPrincipal() p: Principal, @Res({ passthrough: true }) res: HttpResponse): Promise<void> {
    if (p.sessionId) await this.signIns.signOut(p.tenantId, p.userId, p.sessionId);
    res.setHeader("Set-Cookie", clearedSessionCookie());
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
    const mailboxes = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "status"])
      .where("user_id", "=", p.userId)
      .where("tenant_id", "=", p.tenantId)
      .orderBy("created_at")
      .execute();
    const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
    return {
      userId: p.userId,
      tenantId: p.tenantId,
      locale: user.locale,
      csrfToken: token ? csrfTokenOf(token) : null,
      mailboxes: mailboxes.map((m) => ({ ...m, primary: m.id === user.primary_mailbox_id })),
    };
  }
}
