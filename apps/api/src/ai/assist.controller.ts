import { Body, Controller, Get, Header, Inject, Post, Query, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { assertJson } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { sameSite, withRetryAfter } from "./ai.controller.js";
import { DraftReplyDto, RewriteDto, SummarizeDto, SummaryQueryDto, SummaryResponseDto } from "./assist.dto.js";
import { messageBlocks, threadMessages, threadOfMessage, upToTarget } from "./assist.service.js";
import { AiGateway } from "./gateway.js";
import { DRAFT_REPLY_INSTRUCTIONS, draftReplyTask, REWRITE_INSTRUCTIONS, rewriteTask, SUMMARY_INSTRUCTIONS, summaryTask } from "./prompts/index.js";
import { sendAiStream, SSE_DESCRIPTION } from "./sse.js";
import { storedSummary, storeOnDone } from "./summaries.js";

const STREAM = { description: SSE_DESCRIPTION, content: { "text/event-stream": { schema: { type: "string" } } } };
const REFUSALS = ["validation_failed", "unauthenticated", "forbidden", "not_found", "ai_off", "ai_input_too_large", "ai_quota_exceeded", "rate_limited", "unavailable"] as const;

/**
 * Thread summary and composer assist (TASK-028, ADR-014/061), streamed through the gateway. The thread features read the
 * caller's own messages (a foreign thread is 404); mail is always a data block, never an instruction; nothing here sends,
 * saves or changes mail: every answer is text the user decides about in the app.
 */
@ApiTags("ai")
@ApiAuth()
@Controller("ai")
export class AssistController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(AiGateway) private readonly gateway: AiGateway,
  ) {}

  /**
   * Summary of a thread in the UI language (`locale`, default the account's): 3–6 bullets, then open questions / next steps
   * when there are any. Model class `fast`. Messages oldest first, drafts left out, quoted history stripped; a thread too
   * long for one call loses its oldest messages first (`done.omittedBlocks`). Metered as `thread_summary`. A summary that
   * ends with `done` is stored as the caller's latest summary of the thread (`GET /ai/summary`, TASK-028b) before `done` is
   * sent; a stopped or failed one keeps the earlier summary.
   */
  @Post("summarize")
  @ApiOkResponse(STREAM)
  @ApiErrors(...REFUSALS)
  async summarize(@CurrentPrincipal() p: Principal, @Body() body: SummarizeDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertJson(req);
    sameSite(req);
    await withRetryAfter(res, () =>
      sendAiStream(req, res, async (signal) => {
        const { messages, locale, threadId, mailboxId } = await threadMessages(this.db, p, body.threadId);
        upToTarget(messages); // a thread without messages (drafts only) is 404
        const language = body.locale ?? locale;
        const stream = await this.gateway.start(
          p,
          { feature: "thread_summary", modelClass: "fast", instructions: SUMMARY_INSTRUCTIONS, data: messageBlocks(messages), prompt: summaryTask(language), maxTokens: 700, fit: "oldest_first" },
          signal,
        );
        // The newest message is always in the call (the context cap drops the oldest first).
        return storeOnDone(this.db, { tenantId: p.tenantId, userId: p.userId, mailboxId, threadId, basedOnMessageId: messages.at(-1)!.id, language }, stream);
      }),
    );
  }

  /**
   * The caller's stored summary of a thread (TASK-028b): the latest one that finished, with `newMessages` = messages (not
   * drafts) that arrived after the newest one it covered. `summary: null` when there is none. Reading costs no tokens and
   * never starts a new summary. A foreign or unknown thread is 404.
   */
  @Get("summary")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SummaryResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async summary(@CurrentPrincipal() p: Principal, @Query() q: SummaryQueryDto): Promise<SummaryResponseDto> {
    return { summary: await storedSummary(this.db, p, q.threadId) };
  }

  /**
   * A draft of the reply to `messageId` (default the thread's newest message; `threadId` may be left out with `messageId`) following the user's instruction, in the
   * thread's language unless the instruction names another. Plain text, paragraphs separated by a blank line. Model class
   * `smart`; the older messages are context and go first when the thread is too long. Metered as `draft_reply`.
   */
  @Post("draft-reply")
  @ApiOkResponse(STREAM)
  @ApiErrors(...REFUSALS)
  async draftReply(@CurrentPrincipal() p: Principal, @Body() body: DraftReplyDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertJson(req);
    sameSite(req);
    if (!body.threadId && !body.messageId) throw new ApiException("validation_failed", "threadId or messageId is required", [{ field: "threadId", issue: "required" }]);
    if (!body.instruction.trim()) throw new ApiException("validation_failed", "instruction is empty", [{ field: "instruction", issue: "min_length" }]);
    await withRetryAfter(res, () =>
      sendAiStream(req, res, async (signal) => {
        const threadId = body.threadId ?? (await threadOfMessage(this.db, p, body.messageId!));
        const { messages } = await threadMessages(this.db, p, threadId);
        const context = upToTarget(messages, body.messageId);
        return this.gateway.start(
          p,
          {
            feature: "draft_reply",
            modelClass: "smart",
            instructions: DRAFT_REPLY_INSTRUCTIONS,
            data: messageBlocks(context, context.at(-1)!.id),
            prompt: draftReplyTask(body.instruction.trim(), body.tone ?? "neutral"),
            maxTokens: 1200,
            fit: "oldest_first",
          },
          signal,
        );
      }),
    );
  }

  /**
   * Rewrites composer text: `shorten`, `expand`, `formal`, `friendly`, `fix` (spelling and grammar) or `translate` (with
   * `targetLanguage`). Model class `smart`, except `fix` on `fast`: a mechanical correction that must not change wording,
   * where speed matters more than style. The text is a data block (it may hold quoted mail). Metered as `rewrite`.
   */
  @Post("rewrite")
  @ApiOkResponse(STREAM)
  @ApiErrors(...REFUSALS)
  async rewrite(@CurrentPrincipal() p: Principal, @Body() body: RewriteDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertJson(req);
    sameSite(req);
    if (body.action === "translate" && !body.targetLanguage) throw new ApiException("validation_failed", "targetLanguage is required for translate", [{ field: "targetLanguage", issue: "required" }]);
    if (body.action !== "translate" && body.targetLanguage) throw new ApiException("validation_failed", "targetLanguage is only allowed with translate", [{ field: "targetLanguage", issue: "not_allowed" }]);
    if (!body.text.trim()) throw new ApiException("validation_failed", "text is empty", [{ field: "text", issue: "min_length" }]);
    // Room for the answer: "expand" may double the text; ~3 characters per token in the worst common case.
    const tokens = Math.ceil(body.text.length / 3) * (body.action === "expand" ? 2 : 1) + 200;
    await withRetryAfter(res, () =>
      sendAiStream(req, res, (signal) =>
        this.gateway.start(
          p,
          {
            feature: "rewrite",
            modelClass: body.action === "fix" ? "fast" : "smart",
            instructions: REWRITE_INSTRUCTIONS,
            data: [{ label: "text", text: body.text }],
            prompt: rewriteTask(body.action, body.targetLanguage),
            maxTokens: Math.min(Math.max(tokens, 256), 8000),
          },
          signal,
        ),
      ),
    );
  }
}
