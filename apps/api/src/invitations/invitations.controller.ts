import { Body, Controller, Get, Header, Inject, Param, Post, Res } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpResponse } from "../common/http.js";
import { RateLimitedError } from "../drafts/outbox.service.js";
import { IdParam } from "../mail/mail.dto.js";
import { InvitationDto, RespondDto, RespondResultDto } from "./invitations.dto.js";
import { InvitationsService } from "./invitations.service.js";

/** Meeting invitations in mail (TASK-063, ADR-081): the card's data, and answering. */
@ApiTags("messages")
@ApiAuth()
@Controller("messages")
export class InvitationsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  /**
   * The message's meeting invitation (its text/calendar part or .ics file), read from the mail server and parsed.
   * 404 `not_found` with `details[0].issue` none (no calendar part), too_large or invalid (shown as a plain attachment).
   */
  @Get(":id/invitation")
  @Header("Cache-Control", "private, no-store")
  @ApiOkResponse({ type: InvitationDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "rate_limited", "unavailable")
  get(@CurrentPrincipal() p: Principal, @Param() params: IdParam): Promise<InvitationDto> {
    return this.invitations.get(p, params.id);
  }

  /**
   * Accept, Tentative or Decline: sends an iMIP REPLY to the organizer from the invited mailbox, through the outbox with
   * the undo window (DELETE /outbox/{id}). 409 `conflict` with `details[0].issue` not_request, cancelled, no_organizer,
   * not_invited, organizer or no_rsvp when the invitation does not ask this user for an answer.
   */
  @Post(":id/invitation/respond")
  @ApiCreatedResponse({ type: RespondResultDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "conflict", "rate_limited", "unavailable")
  async respond(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Body() body: RespondDto, @Res({ passthrough: true }) res: HttpResponse): Promise<RespondResultDto> {
    try {
      return await this.invitations.respond(p, params.id, body.partstat, body.undoSeconds);
    } catch (error) {
      if (error instanceof RateLimitedError) res.setHeader("Retry-After", String(error.retryAfter));
      throw error;
    }
  }
}
