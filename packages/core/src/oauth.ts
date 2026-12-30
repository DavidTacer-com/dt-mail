// OAuth / MCP discovery documents (TASK-042, ADR-068). Shared by the api (`/api/v1/oauth/metadata/*`) and the web app
// (`/.well-known/*`, where Caddy sends those paths), so both serve byte-identical documents for the same host. Only the
// origin and constants go in: nothing here reads the database.

/** Scopes a client can be granted. `mail.read` is part of every grant. */
export const OAUTH_SCOPES = ["mail.read", "drafts.write", "settings.signature", "settings.auto_reply", "mail.send"] as const;
export type OauthScope = (typeof OAUTH_SCOPES)[number];
/**
 * Scopes a grant gets only when the user ticks them on the consent page: offered unticked, never granted by default and
 * never by a decision that names no scopes (TASK-042c, ADR-076). Sending also needs the account's own switch.
 */
export const OAUTH_OPT_IN_SCOPES: readonly OauthScope[] = ["mail.send"];
/**
 * Asked for in the MCP 401 challenge and granted when a client asks for no scope: everything, so the consent page offers
 * every permission and the user unticks what they do not want (Owner 2026-12-02: the signature tools were never offered,
 * because Claude asks for exactly the challenge's scopes). `mail.send` is asked for too, so the page can offer it, but it
 * is opt-in ({@link OAUTH_OPT_IN_SCOPES}).
 */
export const OAUTH_DEFAULT_SCOPES: readonly OauthScope[] = ["mail.read", "drafts.write", "settings.signature", "settings.auto_reply", "mail.send"];

export const MCP_PATH = "/api/mcp";
export const OAUTH_PATH = "/api/v1/oauth";
export const PROTECTED_RESOURCE_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;

export function isOauthScope(value: string): value is OauthScope {
  return (OAUTH_SCOPES as readonly string[]).includes(value);
}

/** Loopback host names (RFC 8252 native clients; local development). */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/**
 * The public origin of a request from its Host header (never X-Forwarded-Host). https, except a loopback host, which is
 * local development. Null for a missing or malformed host.
 */
export function originFromHost(host: string | undefined): string | null {
  if (!host) return null;
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/.test(h)) return null;
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0]!;
  return `${isLoopbackHost(name) ? "http" : "https"}://${h}`;
}

/** RFC 9728 protected resource metadata of the MCP endpoint. `offline_access` is not listed (MCP 2026-07-28). */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [origin],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "DT Mail",
  };
}

/**
 * RFC 8414 authorization server metadata; issuer = the origin. PKCE S256 only. Public clients, and private_key_jwt for
 * clients whose metadata document names it (ADR-071); never a client secret.
 */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${OAUTH_PATH}/authorize`,
    token_endpoint: `${origin}${OAUTH_PATH}/token`,
    registration_endpoint: `${origin}${OAUTH_PATH}/register`,
    revocation_endpoint: `${origin}${OAUTH_PATH}/revoke`,
    scopes_supported: [...OAUTH_SCOPES, "offline_access"],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"],
    revocation_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** The value of `WWW-Authenticate` on a 401 from the MCP endpoint. */
export function mcpChallenge(origin: string, error?: "invalid_token"): string {
  const parts = [`resource_metadata="${origin}${PROTECTED_RESOURCE_PATH}"`, `scope="${OAUTH_DEFAULT_SCOPES.join(" ")}"`];
  if (error) parts.unshift(`error="${error}"`);
  return `Bearer ${parts.join(", ")}`;
}
