import { type CallHandler, Controller, type ExecutionContext, Inject, Injectable, type NestInterceptor, PayloadTooLargeException, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { catchError, type Observable, throwError } from "rxjs";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiTags } from "@nestjs/swagger";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { safeMime } from "../media/attachments.controller.js";
import { UploadDto } from "./drafts.dto.js";

/** One file per request (multipart field `file`), at most 25 MB; larger → 413 `validation_failed`. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** All of a user's stored uploads together (orphans are cleaned up by TASK-024). */
export const MAX_UPLOADS_TOTAL_BYTES = 250 * 1024 * 1024;

interface MulterFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** A filename safe to store and to put into a MIME header later: no control characters, no path, ≤ 255 code points. */
export function cleanFilename(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const base = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").split(/[/\\]/).at(-1)!.trim();
  const whole = Array.from(base.replace(/[\uD800-\uDFFF]/gu, "�")).slice(0, 255).join("");
  return whole && whole !== "." && whole !== ".." ? whole : "attachment";
}

/** Multer's 413 as `validation_failed` with a detail, so a client can say "file too large" (status 400, ADR-022). */
@Injectable()
class TooLargeDetail implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) =>
        throwError(() => (error instanceof PayloadTooLargeException ? new ApiException("validation_failed", "Request validation failed", [{ field: "file", issue: "too_large" }]) : error)),
      ),
    );
  }
}

@ApiTags("drafts")
@ApiAuth()
@Controller("uploads")
export class UploadsController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  @Post()
  @UseInterceptors(TooLargeDetail, FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 2 } }))
  @ApiConsumes("multipart/form-data")
  @ApiBody({ schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } })
  @ApiCreatedResponse({ type: UploadDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden")
  async upload(@CurrentPrincipal() p: Principal, @UploadedFile() file: MulterFile | undefined): Promise<UploadDto> {
    if (!file) throw new ApiException("validation_failed", "Request validation failed", [{ field: "file", issue: "required" }]);
    const filename = cleanFilename(Buffer.from(file.originalname, "latin1").toString("utf8"));
    const mime = safeMime(file.mimetype || "");
    return this.db.transaction().execute(async (trx) => {
      // Per-user lock, so parallel uploads cannot each pass the quota check.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`uploads:${p.userId}`}, 0))`.execute(trx);
      const used = await trx.selectFrom("uploads").select(sql<string>`coalesce(sum(size), 0)`.as("total")).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).executeTakeFirstOrThrow();
      if (Number(used.total) + file.size > MAX_UPLOADS_TOTAL_BYTES) throw new ApiException("validation_failed", "Upload quota exceeded", [{ field: "file", issue: "quota" }]);
      const row = await trx
        .insertInto("uploads")
        .values({ tenant_id: p.tenantId, user_id: p.userId, filename, mime, size: file.size, content: file.buffer })
        .returning(["id", "filename", "mime", "size"])
        .executeTakeFirstOrThrow();
      return row;
    });
  }
}
