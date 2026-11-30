import { Body, Controller, Delete, HttpCode, Inject, Param, Patch, Post, Req, Res } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { assertJson } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { AddMailboxDto, MailboxDto, MailboxIdParam, MakePrimaryDto, UpdateMailboxDto } from "./account.dto.js";
import { MailboxesService } from "./mailboxes.service.js";

/** Adding, changing and removing further mailboxes (TASK-007b, TASK-023-2); switching the primary (TASK-036). */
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

  /**
   * Makes this further mailbox the account's primary address, confirmed with its current password (IMAP login, the
   * sign-in limits). The old primary keeps signing in to this account (ADR-052). 409 `conflict`: `already_primary`,
   * `not_sign_in_server` (manual or no longer its address's known server), `sign_in_taken` (another account signs in
   * with this address; told only after the password was accepted). 400 `password`/`invalid_credentials`.
   */
  @Post(":id/primary")
  @HttpCode(200)
  @ApiOkResponse({ type: MailboxDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict", "rate_limited", "unavailable")
  makePrimary(
    @CurrentPrincipal() p: Principal,
    @Param() params: MailboxIdParam,
    @Body() body: MakePrimaryDto,
    @Req() req: HttpRequest & { ip?: string },
    @Res({ passthrough: true }) res: HttpResponse,
  ): Promise<MailboxDto> {
    assertJson(req);
    return withRetryAfter(res, () => this.mailboxes.makePrimary(p, params.id, body.password, clientIp(req)));
  }

  /**
   * Removes a further mailbox and everything cached for it (messages, threads, folders, drafts, jobs, its credential);
   * nothing changes on the mail server. 204 at once: the mailbox is gone from every endpoint, the worker deletes the
   * rows in the background. The primary mailbox (the sign-in address) → 409 `conflict` (`primary_mailbox`).
   */
  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict")
  async remove(@CurrentPrincipal() p: Principal, @Param() params: MailboxIdParam): Promise<void> {
    await this.mailboxes.remove(p, params.id);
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
