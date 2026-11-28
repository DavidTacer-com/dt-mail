import { Body, Controller, Inject, Param, Patch, Post, Req, Res } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { assertJson } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { AddMailboxDto, MailboxDto, MailboxIdParam, UpdateMailboxDto } from "./account.dto.js";
import { MailboxesService } from "./mailboxes.service.js";

/** Adding and changing further mailboxes (TASK-007b). Removal is TASK-023. */
@ApiTags("account")
@ApiAuth()
@Controller("mailboxes")
export class MailboxesController {
  constructor(@Inject(MailboxesService) private readonly mailboxes: MailboxesService) {}

  /**
   * Adds a mailbox: the address's preconfigured server, or `manual` settings for an address without one. The password
   * is checked by IMAP login and SMTP AUTH before it is stored. 429 with Retry-After over the attempt limit.
   */
  @Post()
  @ApiCreatedResponse({ type: MailboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "conflict", "rate_limited", "unavailable")
  add(@CurrentPrincipal() p: Principal, @Body() body: AddMailboxDto, @Req() req: HttpRequest & { ip?: string }, @Res({ passthrough: true }) res: HttpResponse): Promise<MailboxDto> {
    assertJson(req);
    return withRetryAfter(res, () => this.mailboxes.add(p, body, clientIp(req)));
  }

  /** Display name and/or a new password (checked against the server; resumes a mailbox paused for a refused one). */
  @Patch(":id")
  @ApiOkResponse({ type: MailboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "rate_limited", "unavailable")
  update(
    @CurrentPrincipal() p: Principal,
    @Param() params: MailboxIdParam,
    @Body() body: UpdateMailboxDto,
    @Req() req: HttpRequest & { ip?: string },
    @Res({ passthrough: true }) res: HttpResponse,
  ): Promise<MailboxDto> {
    assertJson(req);
    return withRetryAfter(res, () => this.mailboxes.update(p, params.id, body, clientIp(req)));
  }
}

const clientIp = (req: HttpRequest & { ip?: string }) => req.ip ?? req.socket.remoteAddress ?? "unknown";

async function withRetryAfter<T>(res: HttpResponse, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const retryAfter = (error as { retryAfter?: number }).retryAfter;
    if (error instanceof ApiException && retryAfter) res.setHeader("Retry-After", String(retryAfter));
    throw error;
  }
}
