import { isLoopbackHost } from "@dt-mail/core";

/**
 * Redirect URI rules (ADR-068): an absolute URL without fragment or userinfo, at most 2,000 characters; `https:` with a
 * real host, or `http:` on a loopback host. No custom schemes. Returns the parsed URL or null.
 */
export function parseRedirectUri(value: unknown): URL | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || value.includes("#") || url.username || url.password) return null;
  if (url.protocol === "https:") return url.hostname && !isLoopbackHost(url.hostname) ? url : null;
  if (url.protocol === "http:") return isLoopbackHost(url.hostname) ? url : null;
  return null;
}

/** Whether `given` matches the registered URI: exact, except that a loopback URI matches on any port (RFC 8252 §7.3). */
export function redirectUriMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  const a = parseRedirectUri(registered);
  const b = parseRedirectUri(given);
  if (!a || !b || a.protocol !== "http:" || b.protocol !== "http:") return false;
  return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}
