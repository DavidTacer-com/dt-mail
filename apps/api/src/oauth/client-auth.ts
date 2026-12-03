import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import { ASSERTION_ALGS, JwksFetchError, type AssertionAlg, type CimdReason, type JwksFetcher } from "./cimd.js";
import { WindowLimit } from "./window-limit.js";

// private_key_jwt client authentication (TASK-042b, ADR-071; RFC 7523 §2.2 and §3, OpenID Connect Core §9). A client
// whose metadata document names it proves itself at the token endpoint with a short-lived JWT signed by a key from its
// own JWK Set. Pure checks here (parse, key choice, signature, claims); the single-use `jti` is stored by the service.
// Nothing of an assertion, a key or a document is logged or returned in an error: only which check failed.

export const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
/** An assertion is a few hundred bytes (RS256 with a 2048-bit key: ~700); anything near this is not one. */
export const MAX_ASSERTION_CHARS = 8192;
/** Longest accepted lifetime (exp − iat, and exp − now). */
export const MAX_ASSERTION_LIFETIME_S = 300;
/** Clock difference we tolerate between the client and us. */
export const CLOCK_SKEW_S = 30;
/** A cached JWK Set is used this long before it is fetched again; a failed fetch is remembered for 30 s. */
export const JWKS_TTL_MS = 5 * 60_000;
export const JWKS_FAILURE_TTL_MS = 30_000;
/** Refetches forced by an unknown `kid`, per jwks_uri: bounded, so random kids cannot make us hammer the client's host. */
export const JWKS_FORCED_REFETCH_PER_MIN = 6;
const MIN_RSA_BITS = 2048;

export type AssertionFailure =
  | "assertion_type"
  | "assertion_missing"
  | "assertion_malformed"
  | "alg"
  | "kid_unknown"
  | "signature"
  | "iss_sub"
  | "aud"
  | "exp"
  | "lifetime"
  | "iat"
  | "nbf"
  | "jti"
  | "jti_replayed"
  | "jwks";

export class ClientAuthError extends Error {
  constructor(
    readonly failure: AssertionFailure,
    /** For `jwks`: why the JWK Set could not be used. */
    readonly detail?: CimdReason | "no_usable_keys",
  ) {
    super(`client assertion: ${failure}${detail ? ` (${detail})` : ""}`);
    this.name = "ClientAuthError";
  }
}

export interface ParsedAssertion {
  alg: AssertionAlg;
  kid: string | null;
  claims: Record<string, unknown>;
  signingInput: Buffer;
  signature: Buffer;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

function jsonPart(part: string): Record<string, unknown> {
  if (!B64URL.test(part)) throw new ClientAuthError("assertion_malformed");
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new ClientAuthError("assertion_malformed");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ClientAuthError("assertion_malformed");
  return v as Record<string, unknown>;
}

/** Splits and decodes a compact JWS. The alg must be RS256 or ES256 (never none or HS*); `crit` is refused. */
export function parseAssertion(jwt: unknown): ParsedAssertion {
  if (typeof jwt !== "string" || !jwt) throw new ClientAuthError("assertion_missing");
  if (jwt.length > MAX_ASSERTION_CHARS) throw new ClientAuthError("assertion_malformed");
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[2] || !B64URL.test(parts[2])) throw new ClientAuthError("assertion_malformed");
  const header = jsonPart(parts[0]!);
  const claims = jsonPart(parts[1]!);
  if (!ASSERTION_ALGS.includes(header.alg as AssertionAlg)) throw new ClientAuthError("alg");
  // We understand no critical extension; `jku`, `jwk`, `x5u`, `x5c` are ignored: keys come only from the registered jwks_uri.
  if (header.crit !== undefined) throw new ClientAuthError("assertion_malformed");
  if (header.kid !== undefined && (typeof header.kid !== "string" || !header.kid || header.kid.length > 200)) throw new ClientAuthError("assertion_malformed");
  return {
    alg: header.alg as AssertionAlg,
    kid: (header.kid as string | undefined) ?? null,
    claims,
    signingInput: Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"),
    signature: Buffer.from(parts[2], "base64url"),
  };
}

/** The `sub` (else `iss`) of an assertion, unverified: only to find the client when the request omits client_id. */
export function unverifiedSubject(jwt: unknown): string | null {
  try {
    const { claims } = parseAssertion(jwt);
    const id = claims.sub ?? claims.iss;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

export interface VerifyKey {
  kid: string | null;
  alg: AssertionAlg;
  key: KeyObject;
}

/**
 * The signing keys of a JWK Set that we can use: RSA ≥ 2048 bits for RS256, EC P-256 for ES256; `use` absent or `sig`;
 * a key whose `alg` is set must name the algorithm it is used for. Private members are never read (createPublicKey with a
 * public-only copy). Malformed keys are skipped, not fatal: one bad key does not lock a client out.
 */
export function usableKeys(jwks: unknown): VerifyKey[] {
  if (!jwks || typeof jwks !== "object" || !Array.isArray((jwks as { keys?: unknown }).keys)) return [];
  const out: VerifyKey[] = [];
  for (const k of (jwks as { keys: unknown[] }).keys.slice(0, 50)) {
    if (!k || typeof k !== "object") continue;
    const j = k as Record<string, unknown>;
    if (j.use !== undefined && j.use !== "sig") continue;
    if (j.key_ops !== undefined && !(Array.isArray(j.key_ops) && j.key_ops.includes("verify"))) continue;
    const kid = typeof j.kid === "string" && j.kid ? j.kid : null;
    try {
      if (j.kty === "RSA" && (j.alg === undefined || j.alg === "RS256") && typeof j.n === "string" && typeof j.e === "string") {
        const key = createPublicKey({ key: { kty: "RSA", n: j.n, e: j.e }, format: "jwk" });
        if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) continue;
        out.push({ kid, alg: "RS256", key });
      } else if (j.kty === "EC" && j.crv === "P-256" && (j.alg === undefined || j.alg === "ES256") && typeof j.x === "string" && typeof j.y === "string") {
        out.push({ kid, alg: "ES256", key: createPublicKey({ key: { kty: "EC", crv: "P-256", x: j.x, y: j.y }, format: "jwk" }) });
      }
    } catch {
      continue;
    }
  }
  return out;
}

/** The key for an assertion: by `kid` when the header has one; without a kid only when exactly one key fits the alg. */
export function pickKey(keys: VerifyKey[], a: Pick<ParsedAssertion, "alg" | "kid">): VerifyKey | null {
  const fit = keys.filter((k) => k.alg === a.alg);
  if (a.kid !== null) return fit.find((k) => k.kid === a.kid) ?? null;
  return fit.length === 1 ? fit[0]! : null;
}

export function signatureValid(a: ParsedAssertion, k: VerifyKey): boolean {
  try {
    if (a.alg === "RS256") return verifySignature("sha256", a.signingInput, k.key, a.signature);
    // JWS ES256 signatures are R || S (64 bytes), not DER.
    if (a.signature.length !== 64) return false;
    return verifySignature("sha256", a.signingInput, { key: k.key, dsaEncoding: "ieee-p1363" }, a.signature);
  } catch {
    return false;
  }
}

const numericDate = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * RFC 7523 §3 claims. `iss` = `sub` = the client_id; `aud` = our token endpoint or our issuer (a string, or an array of
 * which every value is one of those two); `exp` in the future and at most 5 min away; `iat`, when present, not in the
 * future and at most 5 min before `exp`; `nbf`, when present, not in the future; `jti` required. Returns jti and exp.
 */
export function checkClaims(claims: Record<string, unknown>, clientId: string, audiences: string[], nowS = Date.now() / 1000): { jti: string; exp: number } {
  if (claims.iss !== clientId || claims.sub !== clientId) throw new ClientAuthError("iss_sub");
  const aud = claims.aud;
  const auds = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
  if (!auds.length || !auds.every((a) => typeof a === "string" && audiences.includes(a))) throw new ClientAuthError("aud");
  const exp = numericDate(claims.exp);
  if (exp === null || exp + CLOCK_SKEW_S <= nowS) throw new ClientAuthError("exp");
  if (exp - nowS > MAX_ASSERTION_LIFETIME_S + CLOCK_SKEW_S) throw new ClientAuthError("lifetime");
  if (claims.iat !== undefined) {
    const iat = numericDate(claims.iat);
    if (iat === null || iat > nowS + CLOCK_SKEW_S) throw new ClientAuthError("iat");
    if (exp - iat > MAX_ASSERTION_LIFETIME_S) throw new ClientAuthError("lifetime");
  }
  if (claims.nbf !== undefined) {
    const nbf = numericDate(claims.nbf);
    if (nbf === null || nbf > nowS + CLOCK_SKEW_S) throw new ClientAuthError("nbf");
  }
  if (typeof claims.jti !== "string" || !claims.jti || claims.jti.length > 256) throw new ClientAuthError("jti");
  return { jti: claims.jti, exp };
}

interface CacheEntry {
  at: number;
  keys: VerifyKey[] | null;
  failure: CimdReason | null;
  pending: Promise<void> | null;
}

/**
 * In-process cache of clients' JWK Sets (one api process; ADR-071). A set is used for 5 minutes; an assertion whose kid is
 * not in the cached set forces one refetch, at most 6 a minute per URI; concurrent fetches of one URI share one request.
 */
export class JwksCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly forced = new WindowLimit(JWKS_FORCED_REFETCH_PER_MIN, 60_000, 1_000);

  constructor(private readonly fetcher: JwksFetcher) {}

  /** The key that verifies this assertion's header, or ClientAuthError (`kid_unknown`, `jwks`). */
  async keyFor(jwksUri: string, a: Pick<ParsedAssertion, "alg" | "kid">): Promise<VerifyKey> {
    const first = await this.load(jwksUri, false);
    let entry = first.entry;
    let key = entry.keys ? pickKey(entry.keys, a) : null;
    // Key rotation: the client may have published a new key since we cached its set. Not when we just fetched it.
    if (!key && entry.keys && !first.fetched && !this.forced.hit(jwksUri)) {
      ({ entry } = await this.load(jwksUri, true));
      key = entry.keys ? pickKey(entry.keys, a) : null;
    }
    if (key) return key;
    if (!entry.keys) throw new ClientAuthError("jwks", entry.failure ?? "fetch_failed");
    if (!entry.keys.length) throw new ClientAuthError("jwks", "no_usable_keys");
    throw new ClientAuthError("kid_unknown");
  }

  private async load(uri: string, force: boolean): Promise<{ entry: CacheEntry; fetched: boolean }> {
    const cur = this.entries.get(uri);
    if (cur?.pending) {
      await cur.pending;
      return { entry: cur, fetched: true };
    }
    if (cur) {
      const age = Date.now() - cur.at;
      if (cur.keys ? age < JWKS_TTL_MS && !force : age < JWKS_FAILURE_TTL_MS) return { entry: cur, fetched: false };
    }
    const entry: CacheEntry = cur ?? { at: 0, keys: null, failure: null, pending: null };
    entry.pending = (async () => {
      try {
        entry.keys = usableKeys(await this.fetcher(uri));
        entry.failure = null;
      } catch (e) {
        entry.keys = null;
        entry.failure = e instanceof JwksFetchError ? e.reason : "fetch_failed";
      } finally {
        entry.at = Date.now();
        entry.pending = null;
      }
    })();
    if (!cur) {
      if (this.entries.size >= 1_000) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(uri, entry);
    }
    await entry.pending;
    return { entry, fetched: true };
  }
}
