import { Body, Controller, Get, Header, Inject, Put, Req } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { AutoReplyDto, AutoReplyInputDto } from "./auto-reply.dto.js";
import { readAutoReply, saveAutoReply } from "./auto-reply.store.js";

/** Automatic replies (TASK-083, ADR-091); the rules are in `auto-reply.store.ts`. */
@ApiTags("auto-reply")
@ApiAuth()
@Controller("auto-reply")
export class AutoReplyController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /** The caller's automatic reply (off with empty text when never set). */
  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: AutoReplyDto })
  @ApiErrors("unauthenticated")
  async get(@CurrentPrincipal() p: Principal): Promise<AutoReplyDto> {
    return readAutoReply(this.db, p);
  }

  /**
   * Replaces the caller's automatic reply. Switching it on, or changing a text, starts a new period: every sender may
   * get one reply again. Mailboxes left out stop answering. 400 issues: `mailboxes` unknown_mailbox / duplicate /
   * required (on without a mailbox); `body` required (a mailbox that answers has no text); `subject` single_line;
   * `mailboxes.subject` single_line, `mailboxes.body` required / paired; `endsAt` before_start / past (on, already over).
   */
  @Put()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: AutoReplyDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async put(@CurrentPrincipal() p: Principal, @Body() body: AutoReplyInputDto, @Req() req: HttpRequest): Promise<AutoReplyDto> {
    assertJson(req);
    assertSameOrigin(req, "Cross-site request refused");
    return saveAutoReply(this.db, p, body);
  }
}
