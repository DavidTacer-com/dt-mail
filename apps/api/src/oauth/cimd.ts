import { isPublicAddress } from "@dt-mail/mail-servers";
import { lookup } from "node:dns/promises";
import { fetchRemoteImage, ImageFetchError } from "../media/safe-fetch.js";
import type { FetchPolicy } from "../media/ssrf.js";
import { parseRedirectUri } from "./redirect.js";

// Client ID Metadata Documents (TASK-042, ADR-068; MCP 2026-07-28 client registration, draft-ietf-oauth-client-id-
// metadata-document). The client_id is an https URL; we fetch it only through the image proxy's SSRF guard
// (`fetchRemoteImage`: public addresses only, every DNS answer checked and pinned), on port 443, with no redirects,
// at most 5 KB and 5 s, and accept it only when its `client_id` equals the URL.

export const CIMD_MAX_BYTES = 5 * 1024;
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

export interface ClientMetadata {
  clientName: string | null;
  redirectUris: string[];
  applicationType: "web" | "native";
  /** Seconds the document may be used without fetching it again. */
  maxAge: number;
}

export class CimdError extends Error {
  constructor(readonly reason: "url" | "fetch" | "document") {
    super(`client metadata document: ${reason}`);
    this.name = "CimdError";
  }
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
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new CimdError("document");
  const d = doc as Record<string, unknown>;
  if (d.client_id !== clientId) throw new CimdError("document");
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length < 1 || d.redirect_uris.length > 10) throw new CimdError("document");
  const redirectUris = d.redirect_uris.map((u) => {
    if (!parseRedirectUri(u)) throw new CimdError("document");
    return u as string;
  });
  // Public clients only: no secret and no private_key_jwt.
  if (d.token_endpoint_auth_method !== undefined && d.token_endpoint_auth_method !== "none") throw new CimdError("document");
  if (d.grant_types !== undefined && !(Array.isArray(d.grant_types) && d.grant_types.includes("authorization_code"))) throw new CimdError("document");
  const applicationType = d.application_type === "native" ? "native" : "web";
  return { clientName: cleanClientName(d.client_name), redirectUris, applicationType, maxAge: maxAgeOf(cacheControl) };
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
    if (error instanceof ImageFetchError) throw new CimdError("fetch");
    throw error;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(fetched.body.toString("utf8"));
  } catch {
    throw new CimdError("document");
  }
  return parseClientMetadata(clientId, doc, fetched.cacheControl);
}

/** Fetches a client's document (injected, so integration tests can stand in for remote https hosts). */
export type CimdFetcher = (clientId: string) => Promise<ClientMetadata>;
export const CIMD_FETCHER = Symbol("CIMD_FETCHER");
export const defaultCimdFetcher: CimdFetcher = (clientId) => fetchClientMetadata(clientId, cimdFetchPolicy);
