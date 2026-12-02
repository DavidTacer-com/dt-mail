import { authorizationServer } from "../../_lib/oauth/well-known";

// For MCP clients that try OpenID Connect discovery second (MCP 2026-07-28): the same OAuth document; no id tokens.
export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  return authorizationServer(req);
}
