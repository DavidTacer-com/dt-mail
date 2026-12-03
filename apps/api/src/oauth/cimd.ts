import { isPublicAddress } from "@dt-mail/mail-servers";
import { lookup } from "node:dns/promises";
import { fetchRemoteImage, ImageFetchError } from "../media/safe-fetch.js";
import type { FetchPolicy } from "../media/ssrf.js";
import { parseRedirectUri } from "./redirect.js";

// Client ID Metadata Documents (TASK-042, ADR-068; MCP 2026-07-28 client registration, draft-ietf-oauth-client-id-
// metadata-document). The client_id is an https URL; we fetch it only through the image proxy's SSRF guard
// (`fetchRemoteImage`: public addresses only, every DNS answer checked and pinned), on port 443, with no redirects,
// at most 16 KB and 5 s, and accept it only when its `client_id` equals the URL. A document may name `private_key_jwt`
// client authentication with a `jwks_uri` on its own host (TASK-042b, ADR-071); secrets and other methods are refused.

/** ChatGPT's document is about 0.7 KB, Claude Code's less; 16 KB leaves room for long names and ten redirect URIs. */
export const CIMD_MAX_BYTES = 16 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
export const CIMD_MIN_CACHE_S = 300;
export const CIMD_MAX_CACHE_S = 86_400;

/** Where a CIMD fetch may connect: public addresses, port 443 only. */
export const cimdFetchPolicy: FetchPolicy = {
  async resolve(host) {
    const rows = await lookup(host, { all: true, verbatim: true });
    return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
  },
  isAllowedAddress: isPublicAddress,
  ports: new Set([443]),
};

export type ClientAuth = { method: "none" } | { method: "private_key_jwt"; jwksUri: string; signingAlg: "RS256" | "ES256" | null };

export interface ClientMetadata {
  clientName: string | null;
  redirectUris: string[];
  applicationType: "web" | "native";
  /** Seconds the document may be used without fetching it again. */
  maxAge: number;
  /** How the client authenticates at the token endpoint. */
  auth: ClientAuth;
}

/**
 * Which check failed. Shown on the authorize error page and logged (with the client_id URL and tenant id only); never
 * any part of the document.
 */
export type CimdReason =
  | "fetch_blocked"
  | "fetch_timeout"
  | "fetch_redirect"
  | "fetch_http_3xx"
  | "fetch_http_4xx"
  | "fetch_http_5xx"
  | "fetch_failed"
  | "too_large"
  | "not_json"
  | "client_id_mismatch"
  | "redirect_uris"
  | "client_secret"
  | "unsupported_auth_method"
  | "jwks_uri"
  | "signing_alg"
  | "grant_types";

export class CimdError extends Error {
  constructor(readonly reason: CimdReason) {
    super(`client metadata document: ${reason}`);
    this.name = "CimdError";
  }
}

/** Algorithms a client assertion may use; never `none` or an HMAC (a public document has no shared secret). */
export const ASSERTION_ALGS = ["RS256", "ES256"] as const;
export type AssertionAlg = (typeof ASSERTION_ALGS)[number];
const isAssertionAlg = (v: unknown): v is AssertionAlg => v === "RS256" || v === "ES256";

/** A jwks_uri we fetch: https, default port, no userinfo, query or fragment, on exactly the client_id's host. */
export function isSameHostJwksUri(clientId: string, jwksUri: unknown): jwksUri is string {
  if (typeof jwksUri !== "string" || !jwksUri.startsWith("https://") || jwksUri.length > 2000) return false;
  try {
    const u = new URL(jwksUri);
    const c = new URL(clientId);
    return u.href === jwksUri && u.protocol === "https:" && !u.port && !u.username && !u.password && !u.search && !u.hash && u.hostname === c.hostname && !c.port;
  } catch {
    return false;
  }
}

/** The CimdError reason of a failed fetch: kind of failure and HTTP status class, nothing else. */
function fetchReason(e: ImageFetchError): CimdReason {
  if (e.reason === "too_large") return "too_large";
  if (e.reason === "blocked") return "fetch_blocked";
  if (e.reason === "timeout") return "fetch_timeout";
  if (e.reason === "redirects") return "fetch_redirect";
  if (e.status !== undefined && e.status >= 300 && e.status < 400) return "fetch_http_3xx";
  if (e.status !== undefined && e.status >= 400 && e.status < 500) return "fetch_http_4xx";
  if (e.status !== undefined && e.status >= 500 && e.status < 600) return "fetch_http_5xx";
  return "fetch_failed";
}

/** A client_id that names a metadata document: https, a path other than "/", no query, fragment or userinfo. */
export function isCimdClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://") || clientId.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return url.href === clientId && !url.username && !url.password && !url.hash && !url.search && url.pathname.length > 1;
}

/** Self-declared display name: control and bidi characters removed, trimmed, at most 100 characters; null when empty. */
export function cleanClientName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  return s ? [...s].slice(0, 100).join("") : null;
}

function maxAgeOf(cacheControl: string | undefined): number {
  const cc = (cacheControl ?? "").toLowerCase();
  const m = /(?:^|,)\s*max-age=(\d+)/.exec(cc);
  const age = cc.includes("no-store") || cc.includes("no-cache") || !m ? CIMD_MIN_CACHE_S : Number(m[1]);
  return Math.min(CIMD_MAX_CACHE_S, Math.max(CIMD_MIN_CACHE_S, age));
}

/** Validates a parsed document against its URL. */
export function parseClientMetadata(clientId: string, doc: unknown, cacheControl?: string): ClientMetadata {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new CimdError("not_json");
  const d = doc as Record<string, unknown>;
  if (d.client_id !== clientId) throw new CimdError("client_id_mismatch");
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length < 1 || d.redirect_uris.length > 10) throw new CimdError("redirect_uris");
  const redirectUris = d.redirect_uris.map((u) => {
    if (!parseRedirectUri(u)) throw new CimdError("redirect_uris");
    return u as string;
  });
  // A metadata document is public: a secret in it is no secret, and we have no use for one (ADR-071).
  if ("client_secret" in d || "client_secret_expires_at" in d) throw new CimdError("client_secret");
  let auth: ClientAuth;
  if (d.token_endpoint_auth_method === undefined || d.token_endpoint_auth_method === "none") auth = { method: "none" };
  else if (d.token_endpoint_auth_method === "private_key_jwt") {
    if (!isSameHostJwksUri(clientId, d.jwks_uri)) throw new CimdError("jwks_uri");
    const alg = d.token_endpoint_auth_signing_alg;
    if (alg !== undefined && !isAssertionAlg(alg)) throw new CimdError("signing_alg");
    auth = { method: "private_key_jwt", jwksUri: d.jwks_uri, signingAlg: alg ?? null };
  } else throw new CimdError("unsupported_auth_method");
  // Our two grants are what counts; others named (e.g. ChatGPT's jwt-bearer) are ignored, and never served.
  if (d.grant_types !== undefined && !(Array.isArray(d.grant_types) && d.grant_types.includes("authorization_code"))) throw new CimdError("grant_types");
  const applicationType = d.application_type === "native" ? "native" : "web";
  return { clientName: cleanClientName(d.client_name), redirectUris, applicationType, maxAge: maxAgeOf(cacheControl), auth };
}

/** Fetches and validates the document at `clientId` through the SSRF guard. Throws CimdError only. */
export async function fetchClientMetadata(clientId: string, policy: FetchPolicy): Promise<ClientMetadata> {
  let fetched;
  try {
    fetched = await fetchRemoteImage(clientId, policy, {
      maxBytes: CIMD_MAX_BYTES,
      maxRedirects: 0,
      idleTimeoutMs: CIMD_TIMEOUT_MS,
      totalTimeoutMs: CIMD_TIMEOUT_MS,
      headers: { accept: "application/json", "user-agent": "DT-Mail-OAuth/1" },
    });
  } catch (error) {
    if (error instanceof ImageFetchError) throw new CimdError(fetchReason(error));
    throw error;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(fetched.body.toString("utf8"));
  } catch {
    throw new CimdError("not_json");
  }
  return parseClientMetadata(clientId, doc, fetched.cacheControl);
}

/** Fetches a client's document (injected, so integration tests can stand in for remote https hosts). */
export type CimdFetcher = (clientId: string) => Promise<ClientMetadata>;
export const CIMD_FETCHER = Symbol("CIMD_FETCHER");
export const defaultCimdFetcher: CimdFetcher = (clientId) => fetchClientMetadata(clientId, cimdFetchPolicy);

// ---------------------------------------------------------------- JWKS of private_key_jwt clients (ADR-071)

/** A client's JWK Set is small (ChatGPT: one or two RSA keys); 32 KB holds about twenty. */
export const JWKS_MAX_BYTES = 32 * 1024;

export class JwksFetchError extends Error {
  constructor(readonly reason: CimdReason) {
    super(`jwks: ${reason}`);
    this.name = "JwksFetchError";
  }
}

/** Fetches a JWK Set through the same SSRF guard as the document (https 443, public addresses, no redirects, 5 s). */
export async function fetchJwks(jwksUri: string, policy: FetchPolicy): Promise<unknown> {
  let fetched;
  try {
    fetched = await fetchRemoteImage(jwksUri, policy, {
      maxBytes: JWKS_MAX_BYTES,
      maxRedirects: 0,
      idleTimeoutMs: CIMD_TIMEOUT_MS,
      totalTimeoutMs: CIMD_TIMEOUT_MS,
      headers: { accept: "application/jwk-set+json, application/json", "user-agent": "DT-Mail-OAuth/1" },
    });
  } catch (error) {
    if (error instanceof ImageFetchError) throw new JwksFetchError(fetchReason(error));
    throw error;
  }
  try {
    return JSON.parse(fetched.body.toString("utf8"));
  } catch {
    throw new JwksFetchError("not_json");
  }
}

/** Fetches a JWK Set (injected, so integration tests can stand in for remote https hosts). */
export type JwksFetcher = (jwksUri: string) => Promise<unknown>;
export const JWKS_FETCHER = Symbol("JWKS_FETCHER");
export const defaultJwksFetcher: JwksFetcher = (uri) => fetchJwks(uri, cimdFetchPolicy);
