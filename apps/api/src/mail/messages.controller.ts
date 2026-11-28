import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { rewriteMailImages } from "@dt-mail/core";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { ApiErrors } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { IdParam, MessageBodyDto, MessageBodyQueryDto } from "./mail.dto.js";
import { MessageActionsBodyDto, MessageActionsResponseDto } from "./actions.dto.js";
import { MailActions } from "./actions.service.js";
import { messageMetas, notFound, scopeOf } from "./mail.queries.js";

/** null instead of a throw: an image that cannot be signed (bad URL, vault key not loaded) stays blocked. */
function attempt(sign: () => string): string | null {
  try {
    return sign();
  } catch {
    return null;
  }
}

@ApiTags("messages")
@ApiAuth()
@Controller("messages")
export class MessagesController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CapabilityUrls) private readonly caps: CapabilityUrls,
    @Inject(MailActions) private readonly actions: MailActions,
  ) {}

  /** Read/unread and star on single messages; same rules as `POST /threads/actions` (local now, IMAP by the worker, undo). */
  @Post("actions")
  @HttpCode(200)
  @ApiOkResponse({ type: MessageActionsResponseDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found")
  async act(@CurrentPrincipal() p: Principal, @Body() body: MessageActionsBodyDto): Promise<MessageActionsResponseDto> {
    const outcome = await this.actions.onMessages(p, body.action, body.messageIds, body.undoToken);
    const scope = await scopeOf(this.db, p);
    return { items: await messageMetas(this.db, p, scope, { messageIds: outcome.messageIds }, this.caps), undo: outcome.undo };
  }

  /**
   * The message body. `pending`: not downloaded yet — this request asks the worker for it (lazy fetch, any age); the
   * client asks again when the message's next change record arrives. `cid:` images always point at the attachment
   * URL; remote images load through the image proxy only with `images=shown`, otherwise they stay in `data-dt-src`.
   */
  @Get(":id/body")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: MessageBodyDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async body(@CurrentPrincipal() p: Principal, @Param() params: IdParam, @Query() q: MessageBodyQueryDto): Promise<MessageBodyDto> {
    const scope = await scopeOf(this.db, p);
    const message = scope.mailboxIds.length
      ? await this.db
          .selectFrom("messages as m")
          .leftJoin("message_bodies as b", "b.message_id", "m.id")
          .select(["m.id", "m.body_state", "b.text_body", "b.html_body", "b.remote_images", "b.truncated"])
          .where("m.id", "=", params.id)
          .where("m.tenant_id", "=", p.tenantId)
          .where("m.mailbox_id", "in", scope.mailboxIds)
          .executeTakeFirst()
      : undefined;
    if (!message) throw notFound("Message");
    if (message.body_state !== "fetched") {
      if (message.body_state === "pending") {
        await this.db
          .updateTable("messages")
          .set({ body_requested_at: sql<Date>`now()` })
          .where("id", "=", message.id)
          .where("body_state", "=", "pending")
          .where("body_requested_at", "is", null)
          .execute();
      }
      return { state: message.body_state, text: null, html: null, remoteImages: 0, truncated: false };
    }
    let html = message.html_body;
    if (html !== null) {
      const parts = await this.db
        .selectFrom("attachments")
        .select(["id", "content_id"])
        .where("message_id", "=", message.id)
        .where("tenant_id", "=", p.tenantId)
        .where("content_id", "is not", null)
        // Inline image parts only (the worker sets `inline` for image/* with a Content-ID, not marked as attachment):
        // a PDF or HTML part with a Content-ID never gets an inline URL (review round 1).
        .where("inline", "=", true)
        .orderBy(sql`string_to_array(part_id, '.')::int[]`)
        .execute();
      // Content-IDs compared case-insensitively; with duplicates the first part wins.
      const byCid = new Map<string, string>();
      for (const a of parts) if (!byCid.has(a.content_id!.toLowerCase())) byCid.set(a.content_id!.toLowerCase(), a.id);
      html = rewriteMailImages(html, {
        cid: (cid) => {
          const id = byCid.get(cid.toLowerCase());
          return id ? attempt(() => this.caps.signAttachmentUrl(p, id, "inline")) : null;
        },
        ...(q.images === "shown" ? { remote: (url: string) => attempt(() => this.caps.signImageUrl(p, message.id, url)) } : {}),
      });
    }
    return { state: "fetched", text: message.text_body, html, remoteImages: message.remote_images ?? 0, truncated: message.truncated ?? false };
  }
}
