import { createMcpHandler, Server, type AuthInfo, type McpHttpHandler } from "@modelcontextprotocol/server";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiException } from "../common/errors.js";
import type { SignaturesService } from "../account/signatures.service.js";
import type { DraftsService } from "../drafts/drafts.service.js";
import type { OutboxService } from "../drafts/outbox.service.js";
import { appSendUndoSeconds } from "./app-sends.js";
import type { McpPrincipal } from "../oauth/oauth.service.js";
import { MCP_TOOLS, SERVER_INSTRUCTIONS, toolsFor } from "./tools.js";
import { recordUsage, retryAfter } from "./usage.js";

// The MCP protocol layer (TASK-042-2, ADR-068 amendment): the official SDK's `createMcpHandler` serves the 2026-07-28
// revision (per-request envelope, `server/discover`) and falls back to stateless serving for 2025-era clients (Claude's
// connectors today). One low-level `Server` per request, built from the verified caller that the controller passes in
// `authInfo.extra`; the SDK never sees or checks tokens. Tool results are JSON; mail text inside them is marked untrusted.

/** Request bodies larger than this are refused (413) before parsing. */
export const MCP_MAX_BODY = 256 * 1024;

const callerOf = (auth: AuthInfo | undefined): McpPrincipal => {
  const p = auth?.extra?.principal as McpPrincipal | undefined;
  if (!p) throw new Error("MCP request without a verified caller");
  return p;
};

interface Services {
  drafts: DraftsService;
  signatures: SignaturesService;
  outbox: OutboxService;
  sendUndoSeconds: number;
}

function buildServer(db: Kysely<Database>, services: Services, auth: AuthInfo | undefined): Server {
  const caller = callerOf(auth);
  const origin = auth?.resource ? auth.resource.origin : "";
  const server = new Server({ name: "DT Mail", version: "1" }, { capabilities: { tools: { listChanged: false } }, instructions: SERVER_INSTRUCTIONS });

  server.setRequestHandler("tools/list", () => ({
    tools: toolsFor(caller.scopes).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema as never, annotations: t.annotations })),
  }));

  server.setRequestHandler("tools/call", async (request) => {
    const started = Date.now();
    const name = request.params.name;
    const tool = MCP_TOOLS.find((t) => t.name === name);
    const usage = { tenantId: caller.tenantId, userId: caller.userId, grantId: caller.grantId, tool: name };
    const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
    if (!tool) return fail(`unknown tool: ${name.slice(0, 64)}`);
    // The controller refuses a tool outside the token's scopes with HTTP 403 before this runs; kept as a second guard.
    if (!caller.scopes.includes(tool.scope)) {
      await recordUsage(db, { ...usage, outcome: "forbidden", count: 0, ms: 0 });
      return fail(`insufficient_scope: ${tool.scope}`);
    }
    const wait = await retryAfter(db, caller.grantId);
    if (wait) {
      await recordUsage(db, { ...usage, outcome: "rate_limited", count: 0, ms: 0 });
      return fail(`rate_limited: retry after ${wait} s`);
    }
    try {
      const { result, count } = await tool.run({ db, ...services, grantId: caller.grantId, origin }, { tenantId: caller.tenantId, userId: caller.userId }, (request.params.arguments ?? {}) as Record<string, unknown>);
      await recordUsage(db, { ...usage, outcome: "ok", count, ms: Date.now() - started });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const outcome = error instanceof ApiException && error.code === "forbidden" ? "forbidden" : error instanceof ApiException && error.code === "rate_limited" ? "rate_limited" : "error";
      await recordUsage(db, { ...usage, outcome, count: 0, ms: Date.now() - started });
      if (error instanceof ApiException) {
        const detail = error.details?.map((d) => `${d.field}: ${d.issue}`).join("; ");
        return fail(detail ? `${error.code}: ${detail}` : error.code);
      }
      throw error;
    }
  });
  return server;
}

/** One handler for the process; each request gets its own `Server` from the factory. */
export function createDtMcpHandler(db: Kysely<Database>, drafts: DraftsService, signatures: SignaturesService, outbox: OutboxService): McpHttpHandler {
  const services: Services = { drafts, signatures, outbox, sendUndoSeconds: appSendUndoSeconds() };
  return createMcpHandler((ctx) => buildServer(db, services, ctx.authInfo), { legacy: "stateless", responseMode: "json", maxRequestBodySize: MCP_MAX_BODY });
}
