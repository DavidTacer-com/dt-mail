import { Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { IdParam } from "../mail/mail.dto.js";
import { UnsubscribeResultDto } from "./unsubscribe.dto.js";
import { UnsubscribeService } from "./unsubscribe.service.js";

@ApiTags("messages")
@ApiAuth()
@Controller("messages")
export class UnsubscribeController {
  constructor(@Inject(UnsubscribeService) private readonly service: UnsubscribeService) {}

  /**
   * Unsubscribes from the list that sent this message, the way its stored List-Unsubscribe header offers (the message's
   * `unsubscribe.method`): one_click — the server POSTs `List-Unsubscribe=One-Click` to the sender's https URL (public
   * addresses only, no redirects, 5 s); mailto — the server sends the unsubscribe mail from the receiving mailbox; link
   * — nothing is sent, the call only records that the user opened the sender's page. The request has no body: the
   * target is never taken from the client. Repeating it after success sends nothing again.
   */
  @Post(":id/unsubscribe")
  @HttpCode(200)
  @ApiOkResponse({ type: UnsubscribeResultDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "conflict", "rate_limited", "unsubscribe_failed")
  unsubscribe(@CurrentPrincipal() p: Principal, @Param() params: IdParam): Promise<UnsubscribeResultDto> {
    return this.service.unsubscribe(p, params.id);
  }
}
