import { createHash, randomBytes } from "node:crypto";

// Opaque OAuth values (TASK-042, ADR-068): 32 random bytes, base64url. The database keeps SHA-256 hashes with a domain per
// kind, so an MCP token can never be taken for a cookie, a native token, a code or another MCP kind (and vice versa).

export type OauthSecretKind = "access" | "refresh" | "code" | "request";

export const newOauthSecret = (): string => randomBytes(32).toString("base64url");

export const oauthHash = (kind: OauthSecretKind, value: string): Buffer =>
  createHash("sha256").update(`dt-mail/mcp-${kind}/v1|${value}`, "utf8").digest();

/** Shape of every value we issue; anything else is not looked up. */
export const OAUTH_SECRET = /^[A-Za-z0-9_-]{43}$/;

/** PKCE S256 (RFC 7636 §4.6): BASE64URL(SHA256(ASCII(verifier))). */
export const s256 = (verifier: string): string => createHash("sha256").update(verifier, "ascii").digest("base64url");

/** RFC 7636 §4.1: 43–128 characters of [A-Z a-z 0-9 - . _ ~]. */
export const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** An S256 challenge is the base64url of 32 bytes. */
export const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** Owner, 2026-11-27 (native tokens): 15-minute access tokens; refresh tokens 60 days from the last use (rotating). */
export const ACCESS_TTL_S = 15 * 60;
export const REFRESH_IDLE_MS = 60 * 86_400_000;
/** A grant ends 180 days after the consent; the client then asks the user again. */
export const GRANT_MAX_MS = 180 * 86_400_000;
export const CODE_TTL_MS = 60_000;
export const REQUEST_TTL_MS = 10 * 60_000;
/** A rotated refresh token may be presented again this long (a lost response) before it counts as theft. */
export const REFRESH_GRACE_MS = 30_000;
