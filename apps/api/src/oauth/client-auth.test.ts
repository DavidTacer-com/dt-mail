import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { JwksFetchError } from "./cimd.js";
import { checkClaims, ClientAuthError, JwksCache, parseAssertion, pickKey, signatureValid, usableKeys } from "./client-auth.js";

// private_key_jwt checks (TASK-042b, ADR-071). Keys are generated here; nothing reaches a real host.

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsa2 = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const weak = generateKeyPairSync("rsa", { modulusLength: 1024 });
const jwk = (k: KeyObject, extra: Record<string, unknown>) => ({ ...k.export({ format: "jwk" }), ...extra });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function jwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: KeyObject = rsa.privateKey): string {
  const input = `${b64(header)}.${b64(claims)}`;
  const sig = header.alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(input), key);
  return `${input}.${sig.toString("base64url")}`;
}

const CLIENT = "https://chatgpt.example/oauth/client.json";
const AUDS = ["https://h.example/api/v1/oauth/token", "https://h.example"];
const now = 1_800_000_000;
const claims = (extra: Record<string, unknown> = {}) => ({ iss: CLIENT, sub: CLIENT, aud: AUDS[0], exp: now + 60, iat: now, jti: "j-1", ...extra });

describe("parseAssertion", () => {
  it("accepts RS256 and ES256 only; none, HS256 and others are refused", () => {
    expect(parseAssertion(jwt({ alg: "RS256", kid: "a" }, claims())).alg).toBe("RS256");
    expect(parseAssertion(jwt({ alg: "ES256" }, claims(), ec.privateKey)).kid).toBeNull();
    for (const alg of ["none", "HS256", "RS512", "PS256", undefined]) {
      const t = `${b64({ alg })}.${b64(claims())}.c2ln`;
      expect(() => parseAssertion(t), String(alg)).toThrow(new ClientAuthError("alg"));
    }
  });
  it("refuses malformed input, crit headers and oversized assertions", () => {
    expect(() => parseAssertion(undefined)).toThrow(new ClientAuthError("assertion_missing"));
    for (const bad of ["a.b", "a.b.c.d", `${b64({ alg: "RS256" })}.${b64(claims())}.`, `${b64({ alg: "RS256" })}.!!.c2ln`, `${b64({ alg: "RS256", crit: ["x"] })}.${b64(claims())}.c2ln`, `${b64({ alg: "RS256", kid: 5 })}.${b64(claims())}.c2ln`, "x".repeat(9000)]) {
      expect(() => parseAssertion(bad), bad.slice(0, 40)).toThrow(new ClientAuthError("assertion_malformed"));
    }
  });
});

describe("keys and signatures", () => {
  const set = { keys: [jwk(rsa.publicKey, { kid: "r1", use: "sig", alg: "RS256" }), jwk(ec.publicKey, { kid: "e1" }), jwk(weak.publicKey, { kid: "weak" }), jwk(rsa2.publicKey, { kid: "enc", use: "enc" }), { kty: "oct", k: "c2VjcmV0", kid: "hmac" }, { kty: "RSA", kid: "broken", n: "!!", e: "AQAB" }] };
  it("keeps RSA ≥ 2048 and P-256 signing keys; skips weak, encryption, symmetric and broken keys", () => {
    expect(usableKeys(set).map((k) => k.kid)).toEqual(["r1", "e1"]);
    expect(usableKeys({})).toEqual([]);
    expect(usableKeys("nope")).toEqual([]);
  });
  it("verifies a good signature and refuses one by another key", () => {
    const keys = usableKeys(set);
    const good = parseAssertion(jwt({ alg: "RS256", kid: "r1" }, claims()));
    expect(signatureValid(good, pickKey(keys, good)!)).toBe(true);
    const forged = parseAssertion(jwt({ alg: "RS256", kid: "r1" }, claims(), rsa2.privateKey));
    expect(signatureValid(forged, pickKey(keys, forged)!)).toBe(false);
    const es = parseAssertion(jwt({ alg: "ES256", kid: "e1" }, claims(), ec.privateKey));
    expect(signatureValid(es, pickKey(keys, es)!)).toBe(true);
  });
  it("picks by kid; without a kid only when exactly one key fits; never across algorithms", () => {
    const keys = usableKeys(set);
    expect(pickKey(keys, { alg: "RS256", kid: "e1" })).toBeNull();
    expect(pickKey(keys, { alg: "RS256", kid: null })?.kid).toBe("r1");
    expect(pickKey([...keys, ...usableKeys({ keys: [jwk(rsa2.publicKey, { kid: "r2" })] })], { alg: "RS256", kid: null })).toBeNull();
  });
});

describe("checkClaims", () => {
  const fail = (extra: Record<string, unknown>) => {
    try {
      checkClaims(claims(extra), CLIENT, AUDS, now);
      return "ok";
    } catch (e) {
      return (e as ClientAuthError).failure;
    }
  };
  it("accepts iss = sub = client_id, aud = token endpoint or issuer, a short future exp", () => {
    expect(checkClaims(claims(), CLIENT, AUDS, now)).toEqual({ jti: "j-1", exp: now + 60 });
    expect(fail({ aud: AUDS[1] })).toBe("ok");
    expect(fail({ aud: AUDS })).toBe("ok");
    expect(fail({ iat: undefined, nbf: now - 5 })).toBe("ok");
  });
  it("refuses wrong iss/sub, foreign or mixed audiences, expired, too long-lived, future iat/nbf, missing jti", () => {
    expect(fail({ iss: "https://evil.example/c.json" })).toBe("iss_sub");
    expect(fail({ sub: "someone" })).toBe("iss_sub");
    expect(fail({ aud: "https://evil.example/token" })).toBe("aud");
    expect(fail({ aud: [AUDS[0], "https://evil.example/token"] })).toBe("aud");
    expect(fail({ aud: [] })).toBe("aud");
    expect(fail({ exp: now - 31 })).toBe("exp");
    expect(fail({ exp: "soon" })).toBe("exp");
    expect(fail({ exp: now + 400, iat: undefined })).toBe("lifetime");
    expect(fail({ exp: now + 200, iat: now - 200 })).toBe("lifetime");
    expect(fail({ iat: now + 120 })).toBe("iat");
    expect(fail({ nbf: now + 120 })).toBe("nbf");
    expect(fail({ jti: undefined })).toBe("jti");
    expect(fail({ jti: "x".repeat(257) })).toBe("jti");
  });
  it("boundaries: exp exactly 5 min away passes; one second more (beyond the skew) fails", () => {
    expect(fail({ iat: now, exp: now + 300 })).toBe("ok");
    expect(fail({ iat: now, exp: now + 301 })).toBe("lifetime");
  });
});

describe("JwksCache", () => {
  const one = { keys: [jwk(rsa.publicKey, { kid: "r1" })] };
  const two = { keys: [jwk(rsa.publicKey, { kid: "r1" }), jwk(rsa2.publicKey, { kid: "r2" })] };
  it("caches a set, refetches once for an unknown kid (rotation), and says kid_unknown when it is still missing", async () => {
    let doc: unknown = one;
    let n = 0;
    const cache = new JwksCache(async () => {
      n += 1;
      return doc;
    });
    expect((await cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r1" })).kid).toBe("r1");
    expect((await cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r1" })).kid).toBe("r1");
    expect(n).toBe(1);
    doc = two;
    expect((await cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r2" })).kid).toBe("r2");
    expect(n).toBe(2);
    await expect(cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r9" })).rejects.toEqual(new ClientAuthError("kid_unknown"));
    expect(n).toBe(3);
  });
  it("limits forced refetches to 6 a minute per URI, and shares one fetch between concurrent callers", async () => {
    let n = 0;
    const cache = new JwksCache(async () => {
      n += 1;
      await new Promise((r) => setTimeout(r, 10));
      return one;
    });
    await Promise.all([1, 2, 3].map(() => cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r1" })));
    expect(n).toBe(1);
    for (let i = 0; i < 10; i++) await expect(cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: `x${i}` })).rejects.toEqual(new ClientAuthError("kid_unknown"));
    expect(n).toBe(1 + 6);
  });
  it("reports a failed fetch with its reason and does not retry it for 30 s", async () => {
    let n = 0;
    const cache = new JwksCache(async () => {
      n += 1;
      throw new JwksFetchError("fetch_http_4xx");
    });
    await expect(cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r1" })).rejects.toEqual(new ClientAuthError("jwks", "fetch_http_4xx"));
    await expect(cache.keyFor("https://c.example/jwks", { alg: "RS256", kid: "r1" })).rejects.toEqual(new ClientAuthError("jwks", "fetch_http_4xx"));
    expect(n).toBe(1);
    const empty = new JwksCache(async () => ({ keys: [jwk(weak.publicKey, { kid: "w" })] }));
    await expect(empty.keyFor("https://c.example/jwks", { alg: "RS256", kid: "w" })).rejects.toEqual(new ClientAuthError("jwks", "no_usable_keys"));
  });
});
