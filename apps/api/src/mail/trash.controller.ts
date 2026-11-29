import { Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { EmptyTrashBodyDto, EmptyTrashResponseDto } from "./actions.dto.js";
import { MailActions } from "./actions.service.js";

/** Emptying Trash (TASK-023-1, ADR-045). */
@ApiTags("threads")
@ApiAuth()
@Controller("views/trash")
export class TrashController {
  constructor(@Inject(MailActions) private readonly actions: MailActions) {}

  /**
   * Deletes for good every message that is in Trash now, in one mailbox (`mailboxId`) or in all of the caller's
   * mailboxes (or the caller's mailboxes in `domain`, ADR-049): locally at once, on the server by the worker (\Deleted + UID EXPUNGE). No undo. Mail that reaches Trash
   * after the request stays. A foreign or unknown `mailboxId`, or a domain the caller has no mailbox in → 404;
   * both together → 400.
   */
  @Post("empty")
  @HttpCode(200)
  @ApiOkResponse({ type: EmptyTrashResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async empty(@CurrentPrincipal() p: Principal, @Body() body: EmptyTrashBodyDto): Promise<EmptyTrashResponseDto> {
    return { removed: await this.actions.emptyTrash(p, body) };
  }
}
