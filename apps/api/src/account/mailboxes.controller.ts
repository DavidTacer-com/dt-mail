import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Req, Res } from "@nestjs/common";
import { ApiAcceptedResponse, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { assertJson } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { AddMailboxDto, MailboxDto, MailboxIdParam, MakePrimaryDto, PutSignatureDto, SignatureDto, SignaturePreviewDto, SignaturePreviewInputDto, SyncNowDto, SyncNowInputDto, UpdateMailboxDto } from "./account.dto.js";
import { MailboxesService } from "./mailboxes.service.js";
import { SignaturesService } from "./signatures.service.js";
import { SyncNowService } from "./sync-now.service.js";

/** Adding, changing and removing further mailboxes (TASK-007b, TASK-023-2); switching the primary (TASK-036). */
@ApiTags("account")
@ApiAuth()
@Controller("mailboxes")
export class MailboxesController {
  constructor(
    @Inject(MailboxesService) private readonly mailboxes: MailboxesService,
    @Inject(SignaturesService) private readonly signatures: SignaturesService,
    @Inject(SyncNowService) private readonly syncNowService: SyncNowService,
  ) {}

  /**
   * "Preveri novo pošto" (TASK-071, ADR-086): asks the worker to check the caller's mailboxes (or the one given) on the
   * IMAP server now, instead of at the next poll; new mail then arrives through the usual change records and the event
   * stream. 202 at once, before the check ran: the client waits until each listed mailbox's `lastSyncedAt` is at or after
   * `requestedAt`. Paused mailboxes (refused password) are listed in `paused` and not checked. At most one request per
   * user per 10 s reaches the worker; another one within that time returns the earlier answer with `coalesced: true`.
   * Another user's or a removed mailbox: 404.
   */
  @Post("sync-now")
  @HttpCode(202)
  @Header("Cache-Control", "no-store")
  @ApiAcceptedResponse({ type: SyncNowDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  syncNow(@CurrentPrincipal() p: Principal, @Body() body: SyncNowInputDto, @Req() req: HttpRequest): Promise<SyncNowDto> {
    assertJson(req);
    return this.syncNowService.request(p, body.mailboxId);
  }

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

  /** The mailbox's signature and when the composer inserts it (TASK-041). Another user's or a removed mailbox: 404. */
  @Get(":id/signature")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SignatureDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  signature(@CurrentPrincipal() p: Principal, @Param() params: MailboxIdParam): Promise<SignatureDto> {
    return this.signatures.get(p, params.id);
  }

  /**
   * Sets the signature (TASK-041, ADR-067): the HTML is cleaned on the server by the rules of its mode (`simple` or
   * `html`, TASK-041b, ADR-070) and the cleaned version is returned (it can differ from what was sent); blank or null =
   * no signature; the mode and options left out stay. More than 10 240 (`simple`) or 32 768 (`html`) UTF-8 bytes after
   * cleaning: 400 `html`/`too_large`, nothing changes.
   */
  @Put(":id/signature")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SignatureDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  setSignature(@CurrentPrincipal() p: Principal, @Param() params: MailboxIdParam, @Body() body: PutSignatureDto, @Req() req: HttpRequest): Promise<SignatureDto> {
    assertJson(req);
    return this.signatures.set(p, params.id, body);
  }

  /**
   * What `PUT` would store for this HTML in this mode, without storing anything (TASK-041b, ADR-070): the settings show
   * it as a live preview with a note on what was removed. Another user's or a removed mailbox: 404.
   */
  @Post(":id/signature/preview")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SignaturePreviewDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async previewSignature(@CurrentPrincipal() p: Principal, @Param() params: MailboxIdParam, @Body() body: SignaturePreviewInputDto, @Req() req: HttpRequest): Promise<SignaturePreviewDto> {
    assertJson(req);
    await this.signatures.get(p, params.id);
    return this.signatures.preview(body.html, body.mode);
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
