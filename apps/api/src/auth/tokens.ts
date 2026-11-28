import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Opaque session tokens: 32 random bytes, base64url; the database keeps only their SHA-256 (sessions.token_hash).

/**
 * `__Host-` prefix: the browser accepts the cookie only with Secure, Path=/ and no Domain, so a sibling subdomain
 * on the shared server cannot plant or shadow it (cookie tossing).
 */
export const SESSION_COOKIE = "__Host-dt_session";
export const CSRF_HEADER = "x-csrf-token";
/** Owner, 2026-11-27: web sessions last 30 days from the last use, 90 days at most. */
export const SESSION_IDLE_MS = 30 * 86_400_000;
export const SESSION_MAX_MS = 90 * 86_400_000;

/** Owner, 2026-11-27: native access tokens 15 minutes, refresh tokens 60 days from the last use (rotating). */
export const ACCESS_TTL_MS = 15 * 60_000;
export const REFRESH_IDLE_MS = 60 * 86_400_000;

export const newToken = (): string => randomBytes(32).toString("base64url");
export const tokenHash = (token: string): Buffer => createHash("sha256").update(token, "utf8").digest();

/**
 * Native tokens are hashed with their kind as domain: an access or refresh token never matches a cookie row, and
 * code that predates `sessions.kind` (a rollback to an older release) cannot accept one as a cookie.
 */
export const nativeTokenHash = (kind: "access" | "refresh", token: string): Buffer =>
  createHash("sha256").update(`dt-mail/${kind}/v1|${token}`, "utf8").digest();

/** How long a refresh token that was just rotated may be presented again without counting as theft (lost response). */
export const REFRESH_GRACE_MS = 30_000;

/**
 * CSRF token of a cookie session, derived from the session token (no storage): a page on another origin cannot
 * read the cookie, so it cannot compute or read this value.
 */
export const csrfTokenOf = (sessionToken: string): string =>
  createHash("sha256").update(`dt-mail/csrf/v1|${sessionToken}`, "utf8").digest("base64url");

export function csrfMatches(sessionToken: string, header: string | string[] | undefined): boolean {
  if (typeof header !== "string") return false;
  const expected = Buffer.from(csrfTokenOf(sessionToken));
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Every value of a cookie name in the Cookie header (a browser can send several). */
export function cookieValues(header: string | undefined, name: string): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) out.push(part.slice(eq + 1).trim());
  }
  return out;
}

export function sessionCookie(token: string, maxAgeMs: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedSessionCookie = (): string => `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
