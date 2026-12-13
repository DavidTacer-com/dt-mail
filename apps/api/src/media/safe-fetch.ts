import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction, Socket } from "node:net";
import { isIP } from "node:net";
import type { FetchPolicy, ResolvedAddress } from "./ssrf.js";

// Fetches one remote image for the proxy (TASK-030c) with an SSRF guard on every hop: http/https only, allowed ports
// only, every DNS answer must be allowed, and the connection goes to the address that was checked (pinned through a
// custom `lookup`, so a second DNS answer — rebinding — is never used). Redirects are followed by hand (at most 3),
// each target checked again. Nothing of the user's request (cookies, referrer, user agent) is sent upstream.

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_REDIRECTS = 3;

export type FetchFailure = "blocked" | "redirects" | "upstream" | "too_large" | "timeout";

export class ImageFetchError extends Error {
  /** `status`: the upstream HTTP status when `reason` is "upstream" because of a non-200 answer (TASK-042b diagnostics). */
  constructor(
    readonly reason: FetchFailure,
    readonly status?: number,
  ) {
    super(`image fetch failed: ${reason}`);
    this.name = "ImageFetchError";
  }
}

export interface FetchLimits {
  maxBytes?: number;
  maxRedirects?: number;
  /** Socket inactivity, including connect (default 5 s). */
  idleTimeoutMs?: number;
  /** Whole fetch, all hops (default 15 s). */
  totalTimeoutMs?: number;
  /** Aborts the fetch (the client went away). */
  signal?: AbortSignal;
  /** Request headers instead of the image proxy's (`accept`, `user-agent`); `accept-encoding` stays identity. */
  headers?: Record<string, string>;
}

export interface FetchedImage {
  body: Buffer;
  /** The upstream Content-Type header (informational only: the proxy sniffs the bytes). */
  contentType: string | undefined;
  /** The upstream Cache-Control header (CIMD caching, TASK-042). */
  cacheControl?: string | undefined;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const UPSTREAM_HEADERS = {
  accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8",
  // No compression: the size cap counts the bytes we store, and a compressed bomb cannot slip past it.
  "accept-encoding": "identity",
  "user-agent": "DT-Mail-Image-Proxy/1",
};

/** The checked address to connect to for this URL, or ImageFetchError("blocked"). Also the one-click unsubscribe POST's guard (TASK-061). */
export async function target(url: URL, policy: FetchPolicy): Promise<ResolvedAddress> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ImageFetchError("blocked");
  if (url.username || url.password) throw new ImageFetchError("blocked");
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!policy.ports.has(port)) throw new ImageFetchError("blocked");
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: ResolvedAddress[];
  const literal = isIP(host);
  if (literal) addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  else {
    try {
      addresses = await policy.resolve(host);
    } catch {
      throw new ImageFetchError("upstream");
    }
  }
  // Every answer must be allowed: a host that also resolves to an internal address is refused as a whole.
  if (addresses.length === 0 || !addresses.every((a) => policy.isAllowedAddress(a.address))) throw new ImageFetchError("blocked");
  // IPv4 first: most hosts without working IPv6 still publish AAAA records. Every answer passed the check above.
  return addresses.find((a) => a.family === 4) ?? addresses[0]!;
}

const canonicalIp = (ip: string): string => (isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname : ip);

/** A `lookup` that always answers with the pinned, already checked address. */
function pinnedLookup(pinned: ResolvedAddress): LookupFunction {
  return ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
    else callback(null, pinned.address, pinned.family);
  }) as LookupFunction;
}

/** One request to the pinned address; a GET, or a POST of `body` (the one-click unsubscribe, TASK-061). Never follows redirects. */
export function oneHop(url: URL, pinned: ResolvedAddress, policy: FetchPolicy, idleMs: number, signal: AbortSignal, headers: Record<string, string>, body?: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: body === undefined ? "GET" : "POST",
      headers,
      lookup: pinnedLookup(pinned),
      agent: false,
      signal,
      timeout: idleMs,
    });
    req.on("socket", (socket: Socket) => {
      // Defence in depth only (the pinned lookup is the guard): the request may already be written when this runs.
      socket.once("connect", () => {
        const peer = socket.remoteAddress;
        if (!peer || canonicalIp(peer) !== canonicalIp(pinned.address) || !policy.isAllowedAddress(peer)) req.destroy(new ImageFetchError("blocked"));
      });
    });
    req.on("timeout", () => req.destroy(new ImageFetchError("timeout")));
    req.on("response", resolve);
    req.on("error", reject);
    req.end(body);
  });
}

async function readCapped(res: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const length = Number(res.headers["content-length"]);
  if (Number.isFinite(length) && length > maxBytes) {
    res.destroy();
    throw new ImageFetchError("too_large");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) {
      res.destroy();
      throw new ImageFetchError("too_large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Fetches `href` under the policy. Throws ImageFetchError only. */
export async function fetchRemoteImage(href: string, policy: FetchPolicy, limits: FetchLimits = {}): Promise<FetchedImage> {
  const maxBytes = limits.maxBytes ?? MAX_IMAGE_BYTES;
  const maxRedirects = limits.maxRedirects ?? MAX_REDIRECTS;
  const timeout = AbortSignal.timeout(limits.totalTimeoutMs ?? 15_000);
  const signal = limits.signal ? AbortSignal.any([timeout, limits.signal]) : timeout;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new ImageFetchError("blocked");
  }
  try {
    for (let hop = 0; ; hop++) {
      const pinned = await target(url, policy);
      const res = await oneHop(url, pinned, policy, limits.idleTimeoutMs ?? 5_000, signal, { ...UPSTREAM_HEADERS, ...limits.headers, "accept-encoding": "identity" });
      const status = res.statusCode ?? 0;
      if (REDIRECTS.has(status)) {
        res.destroy();
        const location = res.headers.location;
        if (!location || hop >= maxRedirects) throw new ImageFetchError(location ? "redirects" : "upstream");
        try {
          url = new URL(location, url);
        } catch {
          throw new ImageFetchError("upstream");
        }
        continue;
      }
      if (status !== 200) {
        res.destroy();
        throw new ImageFetchError("upstream", status);
      }
      const contentType = res.headers["content-type"];
      return { body: await readCapped(res, maxBytes), contentType, cacheControl: res.headers["cache-control"] };
    }
  } catch (error) {
    if (error instanceof ImageFetchError) throw error;
    if (timeout.aborted) throw new ImageFetchError("timeout");
    if (signal.aborted) throw new ImageFetchError("upstream");
    throw new ImageFetchError("upstream");
  }
}
