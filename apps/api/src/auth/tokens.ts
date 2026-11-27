import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Opaque session tokens: 32 random bytes, base64url; the database keeps only their SHA-256 (sessions.token_hash).

export const SESSION_COOKIE = "dt_session";
export const CSRF_HEADER = "x-csrf-token";
/** Owner, 2026-11-27: web sessions last 30 days from the last use, 90 days at most. */
export const SESSION_IDLE_MS = 30 * 86_400_000;
export const SESSION_MAX_MS = 90 * 86_400_000;

export const newToken = (): string => randomBytes(32).toString("base64url");
export const tokenHash = (token: string): Buffer => createHash("sha256").update(token, "utf8").digest();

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

/** Value of one cookie from the Cookie header, or undefined. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function sessionCookie(token: string, maxAgeMs: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/api/v1; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedSessionCookie = (): string => `${SESSION_COOKIE}=; Path=/api/v1; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
