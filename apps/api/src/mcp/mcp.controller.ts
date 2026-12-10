import { All, Controller, Inject, Req, Res, type OnModuleDestroy } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { MCP_PATH, mcpChallenge, originFromHost, PROTECTED_RESOURCE_PATH } from "@dt-mail/core";
import type { Database, Kysely } from "@dt-mail/db";
import { Public } from "../auth/principal.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { SignaturesService } from "../account/signatures.service.js";
import { DraftsService } from "../drafts/drafts.service.js";
import { OutboxService } from "../drafts/outbox.service.js";
import { OauthService } from "../oauth/oauth.service.js";
import { TenantResolver } from "../tenant/tenant.js";
import { createDtMcpHandler } from "./mcp.handler.js";
import { MCP_TOOLS } from "./tools.js";

// `/api/mcp` (TASK-042-2, ADR-068): outside `/api/v1` and outside OpenAPI. In front of the SDK: the Origin check of the
// transport spec, the bearer token (our own MCP access tokens only: cookies and native tokens are never accepted), the
// tenant from the Host, and the per-tool scope check as an HTTP 403 `insufficient_scope` challenge. The body is parsed
// by the 256 KB parser of `setup.ts`. Nothing of a request or answer is logged here; `mcp_usage` keeps ids and counts.

type Req = HttpRequest & { body?: unknown; originalUrl?: string };

function json(res: HttpResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

/** The tool a JSON-RPC body calls, if it is a single `tools/call`. */
function calledTool(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as { method?: unknown; params?: { name?: unknown } };
  return b.method === "tools/call" && typeof b.params?.name === "string" ? b.params.name : null;
}

@ApiExcludeController()
@Public()
@Controller()
export class McpController implements OnModuleDestroy {
  private readonly handler;

  constructor(
    @Inject(DB) db: Kysely<Database>,
    @Inject(OauthService) private readonly oauth: OauthService,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
    @Inject(DraftsService) drafts: DraftsService,
    @Inject(SignaturesService) signatures: SignaturesService,
    @Inject(OutboxService) outbox: OutboxService,
  ) {
    this.handler = createDtMcpHandler(db, drafts, signatures, outbox);
  }

  async onModuleDestroy(): Promise<void> {
    await this.handler.close();
  }

  @All(MCP_PATH.slice(1))
  async handle(@Req() req: Req, @Res() res: HttpResponse): Promise<void> {
    const origin = originFromHost(req.headers.host);
    if (!origin) return json(res, 400, { error: "invalid_request", error_description: "Host header required" });
    const tenantId = await this.tenants.forRequest(req);
    // DNS rebinding (Streamable HTTP): a browser page on another origin must not reach the endpoint.
    const from = req.headers.origin;
    if (typeof from === "string" && from !== origin) return json(res, 403, { error: "forbidden", error_description: "Origin not allowed" });

    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "");
    const caller = m ? await this.oauth.verifyAccessToken(tenantId, origin, m[1]!) : null;
    if (!caller) {
      return json(res, 401, { error: m ? "invalid_token" : "unauthorized" }, { "WWW-Authenticate": mcpChallenge(origin, m ? "invalid_token" : undefined) });
    }

    const name = calledTool(req.body);
    const tool = name ? MCP_TOOLS.find((t) => t.name === name) : undefined;
    if (tool && !caller.scopes.includes(tool.scope)) {
      const challenge = `Bearer error="insufficient_scope", scope="${[...caller.scopes, tool.scope].join(" ")}", resource_metadata="${origin}${PROTECTED_RESOURCE_PATH}"`;
      return json(res, 403, { error: "insufficient_scope" }, { "WWW-Authenticate": challenge });
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || k === "content-length" || k === "transfer-encoding") continue;
      headers.set(k, Array.isArray(v) ? v.join(", ") : v);
    }
    const request = new Request(`${origin}${req.originalUrl ?? MCP_PATH}`, { method: req.method ?? "POST", headers });
    const response = await this.handler.fetch(request, {
      authInfo: { token: m![1]!, clientId: caller.grantId, scopes: caller.scopes, resource: new URL(`${origin}${MCP_PATH}`), extra: { principal: caller } },
      ...(req.method === "POST" ? { parsedBody: req.body } : {}),
    });
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.setHeader("Cache-Control", "no-store");
    if (!response.body) return void res.end();
    Readable.fromWeb(response.body as unknown as NodeReadableStream).pipe(res);
  }
}
