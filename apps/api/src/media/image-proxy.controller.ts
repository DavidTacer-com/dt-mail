import { Controller, Get, Inject, Param, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { Public } from "../auth/principal.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { TenantResolver } from "../tenant/tenant.js";
import { KeyedLimiter } from "./limiter.js";
import { ImageTokenParam } from "./media.dto.js";
import { abortOnClose, assertTokenContext, NOT_FOUND } from "./owner.js";
import { fetchRemoteImage } from "./safe-fetch.js";
import { sniffImage } from "./sniff.js";
import { IMAGE_FETCH_POLICY, type FetchPolicy } from "./ssrf.js";

/** Headers of every proxied image: never sniffed or run as a document, not shared caches, no referrer onwards. */
export const IMAGE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, max-age=3600",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Referrer-Policy": "no-referrer",
  "Content-Disposition": 'inline; filename="image"',
};

/**
 * Image proxy (TASK-030c, architecture §7.3): remote images of a message load through here, so the sender never sees
 * the user's IP address or user agent. The capability token is the permission (no cookie in the sandboxed iframe).
 */
@ApiTags("media")
@Public()
@Controller()
export class ImageProxyController {
  // Per user: a mail with hundreds of images must not open hundreds of upstream fetches at once; per process: many
  // users together stay within 32 fetches (≤ 320 MB of buffers) and 500 waiting requests.
  private readonly perUser = new KeyedLimiter(6, 200);
  private readonly total = new KeyedLimiter(32, 500);

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CapabilityUrls) private readonly capabilities: CapabilityUrls,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
    @Inject(IMAGE_FETCH_POLICY) private readonly policy: FetchPolicy,
  ) {}

  @Get("img/:token")
  @ApiOkResponse({ description: "The image; its type is recognised from the bytes (never SVG)", content: { "image/*": { schema: { type: "string", format: "binary" } } } })
  @ApiErrors("validation_failed", "not_found", "rate_limited")
  async image(@Param() params: ImageTokenParam, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    const claims = this.capabilities.verify(params.token, "img");
    if (!claims) throw NOT_FOUND();
    await assertTokenContext(this.db, this.tenants, req, claims);
    const own = await this.db
      .selectFrom("messages as m")
      .innerJoin("mailboxes as mb", "mb.id", "m.mailbox_id")
      .select("m.id")
      .where("m.id", "=", claims.messageId)
      .where("m.tenant_id", "=", claims.tenantId)
      .where("mb.tenant_id", "=", claims.tenantId)
      .where("mb.user_id", "=", claims.userId)
      .executeTakeFirst();
    if (!own) throw NOT_FOUND();

    const signal = abortOnClose(req, res);
    const image = await this.perUser.run(claims.userId, () =>
      this.total.run("all", async () => {
        if (signal.aborted) return null; // the client left while this waited
        try {
          return await fetchRemoteImage(claims.url, this.policy, { signal });
        } catch {
          // One answer for every failure: a refused (internal) target must not be told apart from an unreachable one,
          // or signed URLs would map the server's internal DNS names.
          return null;
        }
      }),
    );
    if (!image) throw new ApiException("not_found", "Image not available");
    const mime = sniffImage(image.body);
    if (!mime) throw new ApiException("not_found", "Image not available");
    res.statusCode = 200;
    for (const [k, v] of Object.entries(IMAGE_HEADERS)) res.setHeader(k, v);
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Length", String(image.body.length));
    res.end(image.body);
  }
}
