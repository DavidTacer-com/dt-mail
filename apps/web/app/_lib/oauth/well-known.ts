import { authorizationServerMetadata, originFromHost, protectedResourceMetadata } from "@dt-mail/core";

// The MCP discovery documents on the web host (TASK-042-1, ADR-068): Caddy sends `/.well-known/*` here, not to the api.
// Built by the same `@dt-mail/core` functions as the api's copies, from the request's Host (never X-Forwarded-Host),
// so both return identical documents. Nothing is read from the database.

const headers = { "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" };
const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export function protectedResource(req: Request, path: string[] | undefined): Response {
  const origin = originFromHost(req.headers.get("host") ?? undefined);
  // The resource is `/api/mcp`: its document lives at `…/oauth-protected-resource/api/mcp` (RFC 9728 path insertion), and
  // at the bare path for clients that try the root first.
  const suffix = (path ?? []).join("/");
  if (!origin || (suffix !== "" && suffix !== "api/mcp")) return notFound();
  return Response.json(protectedResourceMetadata(origin), { headers });
}

export function authorizationServer(req: Request): Response {
  const origin = originFromHost(req.headers.get("host") ?? undefined);
  if (!origin) return notFound();
  return Response.json(authorizationServerMetadata(origin), { headers });
}
