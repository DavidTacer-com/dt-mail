import { isIP } from "node:net";
import { Readable } from "node:stream";
import { isPublicAddress } from "@dt-mail/mail-servers";
import { ImageFetchError, oneHop, target } from "../media/safe-fetch.js";
import { defaultFetchPolicy, type FetchPolicy } from "../media/ssrf.js";
import { OPENAI_API, OpenAiProvider } from "./openai.provider.js";
import { AiProviderError, type AiProvider } from "./provider.js";

// Where an OpenAI-compatible key may be sent (TASK-073, ADR-087). The base URL is typed by the user, so it is an SSRF
// vector like a manual mail server (ADR-035) and the image proxy (TASK-030c): https only, ports 443 and 8443, no IP
// literal (TLS needs a name), every DNS answer public — checked when the URL is saved and again on every call, and the
// connection goes to the address that was checked (pinned `lookup` of the image proxy), so DNS rebinding cannot point a
// call at the server's own network. A private or local endpoint is refused (Owner unavailable; decision in ADR-087).

export const OPENAI_PORTS: ReadonlySet<number> = new Set([443, 8443]);
export const MAX_BASE_URL = 300;

/** DNS of the system, public addresses only, the two ports. Tests replace it. */
export const aiEndpointPolicy: FetchPolicy = { resolve: defaultFetchPolicy.resolve, isAllowedAddress: isPublicAddress, ports: OPENAI_PORTS };

export type BaseUrlIssue = "invalid" | "not_https" | "port" | "not_allowed" | "unresolvable";
export type BaseUrlCheck = { ok: true; url: string } | { ok: false; issue: BaseUrlIssue };

/** Syntax only: an https URL without credentials, query or fragment, on an allowed port, with a host name; trailing slashes dropped. */
export function normalizeBaseUrl(raw: string, ports: ReadonlySet<number> = OPENAI_PORTS): BaseUrlCheck {
  const text = raw.trim();
  if (!text || text.length > MAX_BASE_URL) return { ok: false, issue: "invalid" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, issue: "invalid" };
  }
  if (url.protocol !== "https:") return { ok: false, issue: "not_https" };
  if (url.username || url.password || url.search || url.hash) return { ok: false, issue: "invalid" };
  if (!ports.has(url.port ? Number(url.port) : 443)) return { ok: false, issue: "port" };
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(host) || !host.includes(".")) return { ok: false, issue: "not_allowed" };
  const out = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return out.length > MAX_BASE_URL ? { ok: false, issue: "invalid" } : { ok: true, url: out };
}

/** Syntax, then every address of the host must be public (one private answer refuses it). */
export async function checkBaseUrl(raw: string, policy: FetchPolicy = aiEndpointPolicy): Promise<BaseUrlCheck> {
  const n = normalizeBaseUrl(raw, policy.ports);
  if (!n.ok) return n;
  try {
    await target(new URL(n.url), policy);
  } catch (err) {
    return { ok: false, issue: err instanceof ImageFetchError && err.reason === "blocked" ? "not_allowed" : "unresolvable" };
  }
  return n;
}

/**
 * A `fetch` for the adapter that connects only through the guard: the scheme must be one of `schemes` (https; tests
 * also allow http to a local stand-in), the host is checked on every call and the socket is pinned to the checked
 * address. Redirects are not followed (the API has none). A blocked host throws `AiProviderError("blocked")`.
 */
export function guardedFetch(policy: FetchPolicy = aiEndpointPolicy, schemes: readonly string[] = ["https:"]): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (!schemes.includes(url.protocol)) throw new AiProviderError("blocked");
    const signal = init.signal ?? new AbortController().signal;
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    let res;
    try {
      const pinned = await target(url, policy);
      // Idle time up to the gateway's whole-call timeout: a reasoning model can think long before its first byte.
      res = await oneHop(url, pinned, policy, 900_000, signal, { ...headers, "accept-encoding": "identity" }, typeof init.body === "string" ? init.body : undefined);
    } catch (err) {
      if (err instanceof ImageFetchError) throw new AiProviderError(err.reason === "blocked" ? "blocked" : err.reason === "timeout" ? "timeout" : "network");
      throw err;
    }
    const status = res.statusCode ?? 502;
    const out = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(", ") : v);
    const empty = status === 204 || status === 304 || status < 200;
    if (empty) res.destroy();
    return new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status: status < 200 ? 502 : status, headers: out });
  }) as typeof fetch;
}

/** The OpenAI-compatible providers of the gateway (one per base URL) and the base URL check. Tests replace it. */
export interface OpenAiEndpoints {
  /** The default endpoint (`DT_AI_OPENAI_BASE_URL`, else the OpenAI API). */
  readonly defaultBaseUrl: string;
  provider(baseUrl: string): AiProvider;
  checkBaseUrl(raw: string): Promise<BaseUrlCheck>;
}

export const AI_OPENAI = Symbol("AI_OPENAI");

export function openAiEndpoints(policy: FetchPolicy = aiEndpointPolicy, defaultBaseUrl: string = OPENAI_API): OpenAiEndpoints {
  const transport = guardedFetch(policy);
  return {
    defaultBaseUrl,
    provider: (baseUrl) => new OpenAiProvider({ baseUrl, fetch: transport }),
    checkBaseUrl: (raw) => checkBaseUrl(raw, policy),
  };
}
