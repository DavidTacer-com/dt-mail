import { Body, Controller, Inject, Post, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { assertJson } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { DraftsService } from "../drafts/drafts.service.js";
import { scopeMailboxes, scopeOf } from "../mail/mail.queries.js";
import { isTimeZone } from "../search/query.js";
import { sameSite, withRetryAfter } from "./ai.controller.js";
import { AssistantDto } from "./assistant.dto.js";
import { assistantTools } from "./assistant.tools.js";
import { AiGateway } from "./gateway.js";
import { ASSISTANT_INSTRUCTIONS } from "./prompts/index.js";
import { sendAiStream, SSE_DESCRIPTION } from "./sse.js";

const STREAM = {
  description:
    `${SSE_DESCRIPTION} The assistant adds: \`event: tool\` \`{name, phase: start|end, ok?}\`; \`event: source\` \`{threadId, mailboxId, subject}\` (a thread it read); ` +
    "`event: draft` `{draftId, mailboxId, replyToMessageId, to, subject, excerpt, newRecipients}` (a saved, unsent draft); `event: proposal` `{id, action, threadIds, threads: [{threadId, subject, from}], folderId, folderName}` " +
    "(an action for the user to confirm with POST /threads/actions). Its `done` is `{stopReason (end|max_tokens|refusal|limit|other), limit (steps|tokens|input|null), steps, inputTokens, outputTokens, model, mode}`.",
  content: { "text/event-stream": { schema: { type: "string" } } },
};

/**
 * The assistant with tools (TASK-029, ADR-014/062): searches and reads the caller's own mail in the given scope, prepares
 * drafts and proposes actions. It never sends, forwards, deletes or moves mail: a draft waits in Osnutki, a proposal is
 * a button the user confirms. Model class `smart`; every model call of the loop is metered as `assistant`.
 */
@ApiTags("ai")
@ApiAuth()
@Controller("ai")
export class AssistantController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(AiGateway) private readonly gateway: AiGateway,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  /**
   * One assistant turn over the conversation (the client keeps it; the api stores none of it). Scope: `mailboxId`, `domain`
   * or All inboxes; another user's mailbox or a domain without the caller's mailboxes is 404.
   */
  @Post("assistant")
  @ApiOkResponse(STREAM)
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "ai_off", "ai_input_too_large", "ai_quota_exceeded", "rate_limited", "unavailable")
  async assistant(@CurrentPrincipal() p: Principal, @Body() body: AssistantDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertJson(req);
    sameSite(req);
    const msgs = body.messages;
    if (msgs[0]!.role !== "user" || msgs.at(-1)!.role !== "user") throw new ApiException("validation_failed", "The conversation must start and end with the user", [{ field: "messages", issue: "order" }]);
    if (msgs.some((m) => !m.text.trim())) throw new ApiException("validation_failed", "A message is empty", [{ field: "messages", issue: "min_length" }]);
    const timeZone = body.tz ?? "UTC";
    if (!isTimeZone(timeZone)) throw new ApiException("validation_failed", "tz is not a known time zone", [{ field: "tz", issue: "invalid" }]);
    const scope = await scopeOf(this.db, p);
    const mailboxIds = scopeMailboxes(scope, body);
    if (!mailboxIds.length) throw new ApiException("not_found", "Mailbox not found");
    await withRetryAfter(res, () =>
      sendAiStream(req, res, (signal) =>
        this.gateway.startTools(
          p,
          {
            feature: "assistant",
            modelClass: "smart",
            instructions: `${ASSISTANT_INSTRUCTIONS}\nToday is ${new Date().toISOString().slice(0, 10)}.`,
            conversation: msgs.map((m) => ({ role: m.role, text: m.text })),
            tools: assistantTools(this.db, this.drafts, { scope, mailboxIds, timeZone }),
          },
          signal,
        ),
      ),
    );
  }
}
