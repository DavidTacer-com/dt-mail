import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Controller, Get, Inject, Param, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { locateAttachment, openAttachment, PART_LIMITER } from "./attachment-source.js";
import { contentDisposition, safeMime } from "./attachments.controller.js";
import { OPEN_PART, type OpenPart } from "./imap-part.js";
import type { KeyedLimiter } from "./limiter.js";
import { AttachmentIdParam } from "./media.dto.js";
import { clientGone } from "./owner.js";
import { decodeText, expectedKind, PREVIEW_MAX_SIZE, servedType, SNIFF_BYTES, TEXT_PREVIEW_BYTES } from "./preview-type.js";

/**
 * Headers of every preview response, errors included, set before anything is read: the bytes never get our origin
 * (`sandbox`: an opaque origin, no scripts, no plugins of our own), never another type than the one we name
 * (`nosniff`), are framed only by the app (`frame-ancestors`), not loadable by other sites (CORP) and kept in no
 * cache (`no-store`). The PDF viewer needs nothing more (ADR-074).
 */
export const PREVIEW_HEADERS: [string, string][] = [
  ["X-Content-Type-Options", "nosniff"],
  ["Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'self'"],
  ["X-Frame-Options", "SAMEORIGIN"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
  ["Cache-Control", "private, no-store"],
  ["Referrer-Policy", "no-referrer"],
];

/** Reads at least `n` bytes (or the whole stream when shorter); the rest stays in the iterator. */
async function readHead(it: AsyncIterator<Buffer>, n: number): Promise<{ head: Buffer; ended: boolean }> {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < n) {
    const next = await it.next();
    if (next.done) return { head: Buffer.concat(chunks), ended: true };
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value as Uint8Array);
    chunks.push(chunk);
    length += chunk.length;
  }
  return { head: Buffer.concat(chunks), ended: false };
}

/**
 * Attachment preview (TASK-053, ADR-074): the session's own attachment, shown inline only when its bytes prove a type
 * the preview allows. Unlike `/content` there is no capability token: the URL works only with the user's session, so
 * it cannot be shared.
 */
@ApiTags("media")
@ApiAuth()
@Controller("attachments")
export class AttachmentPreviewController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(OPEN_PART) private readonly openPart: OpenPart,
    @Inject(PART_LIMITER) private readonly limiter: KeyedLimiter,
  ) {}

  /**
   * The attachment inline for a preview. PDF, raster images, audio and video stream as the type their bytes prove;
   * text (`previewKind` text) is decoded and returned as UTF-8 `text/plain`, at most the first 1 MiB (`X-Preview-Truncated:
   * true` when cut). Any other type, or bytes that do not match the expected kind: 415 `preview_unavailable`. Over the
   * kind's size cap: 413 `preview_too_large`.
   */
  @Get(":id/preview")
  @ApiOkResponse({
    description: "The attachment, inline, as the type its bytes prove (PDF, raster image, audio, video) or UTF-8 text",
    content: Object.fromEntries(["application/pdf", "image/*", "audio/*", "video/*", "text/plain"].map((t) => [t, { schema: { type: "string", format: "binary" } }])),
  })
  @ApiErrors("validation_failed", "unauthenticated", "not_found", "preview_unavailable", "preview_too_large", "rate_limited", "unavailable")
  async preview(@CurrentPrincipal() p: Principal, @Param() params: AttachmentIdParam, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    for (const [k, v] of PREVIEW_HEADERS) res.setHeader(k, v);
    const a = await locateAttachment(this.db, p, params.id);
    const declared = safeMime(a.mime);
    // Kind and size cap from what the mail says; the bytes decide below.
    const kind = expectedKind(declared, a.filename);
    if (!kind) throw new ApiException("preview_unavailable", "No preview for this type");
    if (!(a.size <= PREVIEW_MAX_SIZE[kind])) throw new ApiException("preview_too_large", "Too large to preview");
    // Decoded bytes are at most the encoded size; the cap also bounds a server that reports a wrong size.
    const maxBytes = kind === "text" ? TEXT_PREVIEW_BYTES + 1 : PREVIEW_MAX_SIZE[kind];

    await this.limiter.run(a.mailboxId, async () => {
      if (clientGone(req, res)) return; // waited in the queue while the client left
      const part = await openAttachment(this.db, this.vault, this.openPart, a, { maxBytes });
      try {
        const it = part.content[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        if (kind === "text") {
          const { head, ended } = await readHead(it, TEXT_PREVIEW_BYTES + 1);
          if (!servedType("text", head.subarray(0, SNIFF_BYTES))) throw new ApiException("preview_unavailable", "Content is not text");
          const truncated = !ended || head.length > TEXT_PREVIEW_BYTES;
          const text = decodeText(head.subarray(0, TEXT_PREVIEW_BYTES), part.charset ?? null, truncated);
          const body = Buffer.from(text, "utf8");
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.setHeader("Content-Disposition", contentDisposition("inline", a.filename));
          res.setHeader("X-Preview-Truncated", String(truncated));
          res.setHeader("Content-Length", String(body.length));
          res.end(body);
          return;
        }
        const { head, ended } = await readHead(it, SNIFF_BYTES);
        const type = servedType(kind, head.subarray(0, SNIFF_BYTES));
        if (!type) throw new ApiException("preview_unavailable", "Content does not match its type");
        res.statusCode = 200;
        res.setHeader("Content-Type", type);
        res.setHeader("Content-Disposition", contentDisposition("inline", a.filename));
        const rest = async function* () {
          yield head;
          if (ended) return;
          for (;;) {
            const next = await it.next();
            if (next.done) return;
            yield next.value;
          }
        };
        // Headers are out: a failure from here on can only cut the response short.
        await pipeline(Readable.from(rest()), res).catch(() => res.destroy());
      } finally {
        await part.close();
      }
    });
  }
}
