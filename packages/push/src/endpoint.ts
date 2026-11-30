/**
 * Where the worker may POST: only the push services of the browsers (ADR-058). The endpoint comes from a browser, i.e.
 * from the client: without this check a user could make the server send requests to any host (SSRF).
 */
export const PUSH_SERVICE_HOSTS: readonly string[] = [
  "push.apple.com", // Safari, iOS/iPadOS Home Screen apps: web.push.apple.com
  "fcm.googleapis.com", // Chrome, Edge on Android, other Chromium
  "push.services.mozilla.com", // Firefox: updates.push.services.mozilla.com
  "notify.windows.com", // Edge on Windows: *.notify.windows.com
];

export const MAX_ENDPOINT_LENGTH = 1024;

/** `DT_PUSH_ALLOW_HOSTS` (tests, local): extra `host[:port]` entries, http allowed for them. Never set on prod. */
export function extraHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.DT_PUSH_ALLOW_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
}

/** The normalised endpoint when it may be used, else `null`. */
export function allowedEndpoint(raw: string, extra: readonly string[] = []): string | null {
  if (raw.length > MAX_ENDPOINT_LENGTH || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || url.hash) return null;
  if (extra.includes(url.host.toLowerCase()) && (url.protocol === "http:" || url.protocol === "https:")) return url.href;
  if (url.protocol !== "https:" || url.port !== "") return null;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? url.href : null;
}
