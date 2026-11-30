import { encryptPayload, type SubscriptionKeys } from "./encrypt.js";
import { vapidAuthorization, type VapidKey } from "./vapid.js";

export interface PushTarget extends SubscriptionKeys {
  endpoint: string;
}

/** What the caller does with the target after a send (ADR-058). */
export type Outcome =
  /** Delivered to the push service. */
  | { kind: "ok"; status: number }
  /** The subscription is gone (404/410): delete the target. */
  | { kind: "gone"; status: number }
  /** Try again later (429, 5xx, network, timeout); `retryAfter` seconds when the service said so. */
  | { kind: "retry"; status: number | null; retryAfter: number | null }
  /** Refused for this message or this key (400, 401, 403, 413 …): count a failure, no retry of this message. */
  | { kind: "failed"; status: number };

export function classify(status: number, retryAfterHeader: string | null): Outcome {
  if (status >= 200 && status < 300) return { kind: "ok", status };
  if (status === 404 || status === 410) return { kind: "gone", status };
  if (status === 429 || status >= 500) {
    const seconds = retryAfterHeader && /^\d{1,6}$/.test(retryAfterHeader.trim()) ? Number(retryAfterHeader.trim()) : null;
    return { kind: "retry", status, retryAfter: seconds };
  }
  return { kind: "failed", status };
}

export interface SendOptions {
  /** Seconds the push service keeps an undelivered message (default 24 h). */
  ttl?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  /** For tests: a stand-in for `fetch`. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: number;
}

/**
 * One encrypted Web Push message (RFC 8030 + 8291 + 8292). The payload is JSON, encrypted for this target only; it is
 * never logged here and the result holds only a status. Redirects are not followed (the endpoint was checked, its
 * redirect target was not).
 */
export async function sendWebPush(target: PushTarget, payload: unknown, key: VapidKey, options: SendOptions = {}): Promise<Outcome> {
  const body = encryptPayload(Buffer.from(JSON.stringify(payload), "utf8"), target);
  try {
    const res = await (options.fetch ?? fetch)(target.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      headers: {
        Authorization: vapidAuthorization(target.endpoint, key, options.now),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(options.ttl ?? 86_400),
        Urgency: options.urgency ?? "normal",
      },
      body,
    });
    // Drain the body (small): keeps the connection reusable, never read for logs.
    await res.arrayBuffer().catch(() => undefined);
    return classify(res.status, res.headers.get("retry-after"));
  } catch {
    return { kind: "retry", status: null, retryAfter: null };
  }
}

/** Backoff after `failures` failures in a row: 1 min × 2^(n-1), at most 6 h; a service's Retry-After wins if longer. */
export function backoffMs(failures: number, retryAfterSeconds: number | null = null): number {
  const base = Math.min(60_000 * 2 ** Math.max(0, failures - 1), 6 * 3600_000);
  return Math.max(base, (retryAfterSeconds ?? 0) * 1000);
}

/** After this many failures in a row a target is deleted (a device that is gone without a 410). */
export const MAX_FAILURES = 20;
