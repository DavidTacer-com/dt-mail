import { pipeline } from "node:stream/promises";
import { Controller, Get, Inject, Param, Query, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { Public } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { TenantResolver } from "../tenant/tenant.js";
import { locateAttachment, openAttachment, PART_LIMITER } from "./attachment-source.js";
import { OPEN_PART, type OpenPart } from "./imap-part.js";
import type { KeyedLimiter } from "./limiter.js";
import { AttachmentContentQueryDto, AttachmentIdParam } from "./media.dto.js";
import { assertTokenContext, clientGone, NOT_FOUND } from "./owner.js";

/**
 * Types a browser may show inline from our origin. Anything else is a download, served as application/octet-stream.
 * Not PDF (a built-in viewer on our origin is a large attack surface and does not run under `sandbox`) and not
 * text/plain (the original charset is unknown here).
 */
export const INLINE_SAFE = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "video/mp4",
  "video/webm",
]);

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

/** A plain `type/subtype` (parameters dropped, lower case), or application/octet-stream. */
export function safeMime(mime: string): string {
  const m = mime.split(";")[0]!.trim().toLowerCase();
  return MIME.test(m) ? m : "application/octet-stream";
}

/**
 * `Content-Disposition` with an ASCII fallback and the RFC 5987 `filename*` form (UTF-8). Control characters, quotes,
 * backslashes and path separators never reach the header.
 */
export function contentDisposition(disposition: "inline" | "attachment", filename: string | null): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const trimmed = (filename ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/[/\\]/g, "_").trim();
  // By code points: slicing UTF-16 units could split a surrogate pair, and encodeURIComponent throws on a lone one.
  const clean = Array.from(trimmed.replace(/[\uD800-\uDFFF]/gu, "\uFFFD")).slice(0, 255).join("") || "attachment";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["%]/g, "_");
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Attachment content (TASK-030c, ADR-011, ADR-013): streamed from IMAP on demand by part id. The capability token is
 * the permission and fixes the disposition; the query's `disposition` must match it.
 */
@ApiTags("media")
@Public()
@Controller()
export class AttachmentsController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CapabilityUrls) private readonly capabilities: CapabilityUrls,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(OPEN_PART) private readonly openPart: OpenPart,
    @Inject(PART_LIMITER) private readonly limiter: KeyedLimiter,
  ) {}

  @Get("attachments/:id/content")
  @ApiOkResponse({ description: "The decoded attachment bytes, streamed", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } })
  @ApiErrors("validation_failed", "forbidden", "not_found", "rate_limited", "unavailable")
  async content(@Param() params: AttachmentIdParam, @Query() query: AttachmentContentQueryDto, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    const claims = this.capabilities.verify(query.t, "att");
    if (!claims || claims.attachmentId !== params.id || claims.disposition !== query.disposition) throw NOT_FOUND();
    await assertTokenContext(this.db, this.tenants, req, claims);
    const row = await locateAttachment(this.db, claims, claims.attachmentId);

    const stored = safeMime(row.mime);
    const disposition = claims.disposition === "inline" && INLINE_SAFE.has(stored) ? "inline" : "attachment";
    // All header values are built before the first is set: nothing can fail half-way with a stored type on the error.
    const headers: [string, string][] = [
      ["X-Content-Type-Options", "nosniff"],
      ["Content-Security-Policy", "default-src 'none'; sandbox"],
      ["Content-Type", disposition === "inline" ? stored : "application/octet-stream"],
      ["Content-Disposition", contentDisposition(disposition, row.filename)],
      // Mail content stays out of the browser's disk cache (shared computers, after sign-out).
      ["Cache-Control", "no-store"],
      ["Referrer-Policy", "no-referrer"],
    ];

    await this.limiter.run(row.mailboxId, async () => {
      if (clientGone(req, res)) return; // waited in the queue while the client left
      const part = await openAttachment(this.db, this.vault, this.openPart, row);
      try {
        res.statusCode = 200;
        for (const [k, v] of headers) res.setHeader(k, v);
        // Headers are out: a failure from here on can only cut the response short.
        await pipeline(part.content, res).catch(() => res.destroy());
      } finally {
        await part.close();
      }
    });
  }
}
