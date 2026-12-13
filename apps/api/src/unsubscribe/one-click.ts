import { lookup } from "node:dns/promises";
import { isPublicAddress } from "@dt-mail/mail-servers";
import { ImageFetchError, oneHop, target } from "../media/safe-fetch.js";
import type { FetchPolicy } from "../media/ssrf.js";

// RFC 8058 one-click unsubscribe, sent by the server (TASK-061, ADR-080). The POST goes through the image proxy's SSRF
// guard (`target` + `oneHop`): every DNS answer must be a public address, the connection is pinned to the checked
// address (no DNS rebinding), and the peer is checked again on connect. On top of that: https on port 443 only, no
// redirects (a 3xx answer is not followed), a 5 s cap on the whole request, nothing of the user's (no cookies, no
// credentials, no referrer, a neutral user agent), and the response body is never read.

export const ONE_CLICK_TIMEOUT_MS = 5_000;
export const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";
const HEADERS = {
  "content-type": "application/x-www-form-urlencoded",
  "content-length": String(Buffer.byteLength(ONE_CLICK_BODY)),
  "user-agent": "DT-Mail-Unsubscribe/1",
  accept: "*/*",
  "accept-encoding": "identity",
};

/** Where a one-click POST may go; `protocols` exists so a test can point it at a local http server. */
export interface OneClickPolicy extends FetchPolicy {
  protocols: ReadonlySet<string>;
}

export const ONE_CLICK_POLICY = Symbol("ONE_CLICK_POLICY");

export const oneClickPolicy: OneClickPolicy = {
  async resolve(host) {
    const rows = await lookup(host, { all: true, verbatim: true });
    return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
  },
  isAllowedAddress: isPublicAddress,
  ports: new Set([443]),
  protocols: new Set(["https:"]),
};

/** Why a one-click POST did not count: refused by the guard, no answer in time, or anything else (network, 4xx/5xx). */
export type OneClickFailure = "blocked" | "timeout" | "failed";

export class OneClickError extends Error {
  constructor(
    readonly reason: OneClickFailure,
    readonly status?: number,
  ) {
    super(`one-click unsubscribe failed: ${reason}`);
    this.name = "OneClickError";
  }
}

/**
 * POSTs `List-Unsubscribe=One-Click` to `href`. Resolves with the HTTP status when the sender accepted it (2xx, or a 3xx
 * redirect, which is not followed: the request itself arrived); throws OneClickError otherwise.
 */
export async function postOneClick(href: string, policy: OneClickPolicy, totalMs = ONE_CLICK_TIMEOUT_MS): Promise<number> {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new OneClickError("blocked");
  }
  if (!policy.protocols.has(url.protocol)) throw new OneClickError("blocked");
  const signal = AbortSignal.timeout(totalMs);
  try {
    const pinned = await target(url, policy);
    const res = await oneHop(url, pinned, policy, totalMs, signal, HEADERS, ONE_CLICK_BODY);
    // The body is never read: nothing of it is used or passed on, and a large or slow one costs nothing.
    res.destroy();
    const status = res.statusCode ?? 0;
    if (status >= 200 && status < 400) return status;
    throw new OneClickError("failed", status);
  } catch (error) {
    if (error instanceof OneClickError) throw error;
    if (error instanceof ImageFetchError && error.reason === "blocked") throw new OneClickError("blocked");
    if (signal.aborted || (error instanceof ImageFetchError && error.reason === "timeout")) throw new OneClickError("timeout");
    throw new OneClickError("failed");
  }
}
