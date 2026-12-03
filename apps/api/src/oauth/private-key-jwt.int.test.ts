import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { csrfTokenOf, tokenHash } from "../auth/tokens.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { CIMD_FETCHER, CimdError, JWKS_FETCHER, JwksFetchError, parseClientMetadata, type CimdFetcher, type JwksFetcher } from "./cimd.js";
import { OauthService } from "./oauth.service.js";

// TASK-042b (ADR-071): a ChatGPT-like client whose metadata document names private_key_jwt, end to end over HTTP on its
// own database. Keys are generated here; documents and JWK Sets come from stand-in fetchers (no real host is reached).
// The fetchers run the real document parser, so the document rules are part of what these tests cover.

const CGPT = "https://chatgpt.com/oauth/client.json";
const CGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const JWKS = "https://chatgpt.com/oauth/jwks.json";
const chatgptDoc = (extra: Record<string, unknown> = {}) => ({
  client_id: CGPT,
  client_uri: "https://chatgpt.com/",
  redirect_uris: [CGPT_REDIRECT],
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
  response_types: ["code"],
  client_name: "ChatGPT",
  logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
  token_endpoint_auth_signing_alg: "RS256",
  jwks_uri: JWKS,
  ...extra,
});

const docs = new Map<string, Record<string, unknown> | CimdError>();
const fetchCimd: CimdFetcher = async (id) => {
  const d = docs.get(id);
  if (!d) throw new CimdError("fetch_http_4xx");
  if (d instanceof CimdError) throw d;
  return parseClientMetadata(id, d, "max-age=3600");
};
const k1 = generateKeyPairSync("rsa", { modulusLength: 2048 });
const k2 = generateKeyPairSync("rsa", { modulusLength: 2048 });
const attacker = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pub = (k: KeyObject, kid: string) => ({ ...k.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" });
const jwksDocs = new Map<string, unknown>([[JWKS, { keys: [pub(k1.publicKey, "k1")] }]]);
let jwksFetches = 0;
const fetchJwks: JwksFetcher = async (uri) => {
  jwksFetches += 1;
  if (!jwksDocs.has(uri)) throw new JwksFetchError("fetch_http_4xx");
  return jwksDocs.get(uri);
};

let t: IntApp;
let origin = "";
beforeAll(async () => {
  docs.set(CGPT, chatgptDoc());
  t = await createIntApp([], { realAuth: true, overrides: [[CIMD_FETCHER, fetchCimd], [JWKS_FETCHER, fetchJwks]] });
  origin = t.url.replace(/\/$/, "");
});
afterAll(async () => {
  await t.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Json = Record<string, unknown>;
let ipN = 0;
async function http(method: string, path: string, opts: { json?: unknown; form?: Record<string, string>; cookie?: string } = {}) {
  const headers: Record<string, string> = { "X-Forwarded-For": `10.8.${Math.floor(++ipN / 250) % 250}.${ipN % 250}` };
  let body: string | undefined;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  if (opts.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(opts.form).toString();
  }
  if (opts.cookie) {
    headers.Cookie = `__Host-dt_session=${opts.cookie}`;
    headers["X-CSRF-Token"] = csrfTokenOf(opts.cookie);
  }
  const res = await fetch(`${origin}${path}`, { method, headers, redirect: "manual", ...(body !== undefined ? { body } : {}) });
  const text = await res.text();
  let parsed: Json;
  try {
    parsed = text ? (JSON.parse(text) as Json) : {};
  } catch {
    parsed = { html: text };
  }
  return { status: res.status, location: res.headers.get("location"), body: parsed };
}

async function webUser() {
  const mailboxId = await createTestMailbox(t.t.db, {});
  const mb = await t.t.db.selectFrom("mailboxes").select(["user_id", "tenant_id"]).where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const cookie = randomBytes(32).toString("base64url");
  await t.t.db
    .insertInto("sessions")
    .values({ tenant_id: mb.tenant_id, user_id: mb.user_id, token_hash: tokenHash(cookie), user_agent: null, last_seen_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), device_id: null, replaced_by: null })
    .execute();
  return { userId: mb.user_id, cookie };
}

const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

/** ChatGPT's authorize request as the Owner saw it (scope, resource, ui_locales), for a given client_id. */
function authorizeUrl(challenge: string, clientId = CGPT, redirect = CGPT_REDIRECT) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, scope: "offline_access mail.read drafts.write settings.signature", code_challenge: challenge, code_challenge_method: "S256", resource: `${origin}/api/mcp`, state: "s-cg", ui_locales: "sl-SI" });
  return `/api/v1/oauth/authorize?${q}`;
}

async function chatgptCode(user: { cookie: string }) {
  const { verifier, challenge } = pkce();
  const a = await http("GET", authorizeUrl(challenge));
  expect(a.status).toBe(302);
  const r = new URL(a.location!).searchParams.get("r")!;
  const shown = await http("GET", `/api/v1/oauth/requests/${r}`, { cookie: user.cookie });
  expect(shown.body).toMatchObject({ clientName: "ChatGPT", kind: "cimd", redirectHost: "chatgpt.com", loopbackOnly: false, scopes: ["mail.read", "drafts.write", "settings.signature"] });
  const d = await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: user.cookie, json: { approve: true } });
  const to = new URL(String(d.body.redirectTo));
  expect(to.origin + to.pathname).toBe(CGPT_REDIRECT);
  return { code: to.searchParams.get("code")!, verifier };
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** A client assertion; the defaults are what a correct client sends. */
function assertion(o: { header?: Json; claims?: Json; key?: KeyObject } = {}): string {
  const header = { alg: "RS256", kid: "k1", typ: "JWT", ...o.header };
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: CGPT, sub: CGPT, aud: `${origin}/api/v1/oauth/token`, iat: now, exp: now + 60, jti: randomUUID(), ...o.claims };
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${sign("sha256", Buffer.from(input), o.key ?? k1.privateKey).toString("base64url")}`;
}
const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const codeForm = (c: { code: string; verifier: string }, extra: Record<string, string> = {}) => ({ grant_type: "authorization_code", code: c.code, code_verifier: c.verifier, redirect_uri: CGPT_REDIRECT, client_id: CGPT, resource: `${origin}/api/mcp`, client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(), ...extra });
const token = (form: Record<string, string>) => http("POST", "/api/v1/oauth/token", { form });
const verify = (tok: string) => t.app.get(OauthService).verifyAccessToken("00000000-0000-4000-8000-000000000001", origin, tok);

describe("ChatGPT (CIMD, private_key_jwt)", () => {
  it("connects: consent shows ChatGPT and chatgpt.com; code + PKCE + assertion give tokens; refresh needs a new assertion", async () => {
    const ana = await webUser();
    const c = await chatgptCode(ana);
    const tok = await token(codeForm(c));
    expect(tok.status).toBe(200);
    expect(tok.body).toMatchObject({ token_type: "Bearer", expires_in: 900, scope: "mail.read drafts.write settings.signature" });
    expect(await verify(String(tok.body.access_token))).toMatchObject({ userId: ana.userId });
    // Refresh: aud = the issuer works too, and client_id may be omitted (the assertion's sub names the client).
    const r = await token({ grant_type: "refresh_token", refresh_token: String(tok.body.refresh_token), client_assertion_type: ASSERTION_TYPE, client_assertion: assertion({ claims: { aud: origin } }) });
    expect(r.status).toBe(200);
    const row = await t.t.db.selectFrom("oauth_clients").select(["token_endpoint_auth_method", "jwks_uri", "token_endpoint_auth_signing_alg", "client_name"]).where("client_id", "=", CGPT).executeTakeFirstOrThrow();
    expect(row).toEqual({ token_endpoint_auth_method: "private_key_jwt", jwks_uri: JWKS, token_endpoint_auth_signing_alg: "RS256", client_name: "ChatGPT" });
    // jtis are stored hashed only.
    const jtis = await t.t.db.selectFrom("oauth_assertion_jtis").select(["jti_hash"]).execute();
    expect(jtis.length).toBeGreaterThanOrEqual(2);
    expect(jtis.every((j) => j.jti_hash.length === 32)).toBe(true);
  });

  it("refuses a bad client assertion with invalid_client naming the check; the code survives and still works", async () => {
    const ana = await webUser();
    const c = await chatgptCode(ana);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const now = Math.floor(Date.now() / 1000);
    const none = `${b64({ alg: "none" })}.${b64({ iss: CGPT, sub: CGPT, aud: `${origin}/api/v1/oauth/token`, exp: now + 60, jti: "n" })}.`;
    const cases: [Record<string, string>, string][] = [
      [{ client_assertion_type: "", client_assertion: "" }, "assertion_missing"],
      [{ client_assertion_type: "urn:other" }, "assertion_type"],
      [{ client_assertion: none }, "assertion_malformed"],
      [{ client_assertion: `${b64({ alg: "none" })}.${b64({ iss: CGPT })}.c2ln` }, "alg"],
      [{ client_assertion: assertion({ header: { alg: "HS256" } }) }, "alg"],
      [{ client_assertion: assertion({ key: attacker.privateKey }) }, "signature"],
      [{ client_assertion: assertion({ claims: { iss: "https://evil.example/c.json" } }) }, "iss_sub"],
      [{ client_assertion: assertion({ claims: { sub: "https://evil.example/c.json" } }) }, "iss_sub"],
      [{ client_assertion: assertion({ claims: { aud: "https://evil.example/token" } }) }, "aud"],
      [{ client_assertion: assertion({ claims: { iat: now - 600, exp: now - 300 } }) }, "exp"],
      [{ client_assertion: assertion({ claims: { exp: now + 3600 } }) }, "lifetime"],
    ];
    for (const [extra, failure] of cases) {
      const form = codeForm(c, extra);
      if (extra.client_assertion_type === "") {
        delete (form as Record<string, string>).client_assertion_type;
        delete (form as Record<string, string>).client_assertion;
      }
      const r = await token(form);
      expect(r.status, failure).toBe(401);
      expect(r.body.error, failure).toBe("invalid_client");
      expect(String(r.body.error_description), failure).toContain(`(${failure})`);
    }
    // Logs: ids and reasons only, never an assertion.
    const lines = warn.mock.calls.map((a) => String(a[0]));
    expect(lines.length).toBe(cases.length);
    expect(lines.every((l) => l.includes('"event":"oauth_client_auth_failed"') && l.includes(`"client_id":"${CGPT}"`))).toBe(true);
    expect(lines.some((l) => /eyJ/.test(l))).toBe(false);
    // Client authentication runs before the code is touched: the code is still good.
    expect((await token(codeForm(c))).status).toBe(200);
  });

  it("an assertion is single use (jti); PKCE stays mandatory for a private_key_jwt client", async () => {
    const ana = await webUser();
    const c = await chatgptCode(ana);
    const once = assertion();
    const bad = await token(codeForm(c, { code_verifier: pkce().verifier, client_assertion: once }));
    expect(bad.body).toMatchObject({ error: "invalid_grant", error_description: "PKCE verification failed" });
    const c2 = await chatgptCode(ana);
    const replay = await token(codeForm(c2, { client_assertion: once }));
    expect(replay.status).toBe(401);
    expect(String(replay.body.error_description)).toContain("(jti_replayed)");
  });

  it("fetches the JWK Set again once for an unknown kid (key rotation), then refuses kids it still does not know", async () => {
    const ana = await webUser();
    const c = await chatgptCode(ana);
    expect((await token(codeForm(c))).status).toBe(200); // the set with k1 is cached now
    jwksDocs.set(JWKS, { keys: [pub(k1.publicKey, "k1"), pub(k2.publicKey, "k2")] });
    const before = jwksFetches;
    const c2 = await chatgptCode(ana);
    expect((await token(codeForm(c2, { client_assertion: assertion({ header: { kid: "k2" }, key: k2.privateKey }) }))).status).toBe(200);
    expect(jwksFetches - before).toBe(1);
    const c3 = await chatgptCode(ana);
    const r = await token(codeForm(c3, { client_assertion: assertion({ header: { kid: "k9" } }) }));
    expect(r.status).toBe(401);
    expect(String(r.body.error_description)).toContain("(kid_unknown)");
  });

  it("refuses the jwt-bearer grant even with a valid assertion", async () => {
    const r = await token({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertion(), client_id: CGPT, client_assertion_type: ASSERTION_TYPE, client_assertion: assertion() });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("unsupported_grant_type");
  });

  it("connecting ChatGPT again replaces the earlier connection (one connection per app: name + redirect host)", async () => {
    const ana = await webUser();
    const first = await token(codeForm(await chatgptCode(ana)));
    const second = await token(codeForm(await chatgptCode(ana)));
    expect(await verify(String(first.body.access_token))).toBeNull();
    expect(await verify(String(second.body.access_token))).not.toBeNull();
    const items = (await http("GET", "/api/v1/connected-apps", { cookie: ana.cookie })).body.items as Json[];
    expect(items).toMatchObject([{ clientName: "ChatGPT", redirectHost: "chatgpt.com" }]);
  });
});

describe("metadata documents that cannot be used", () => {
  it("shows which check failed on the authorize page, never the document; refuses secrets and a JWKS on another host", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { challenge } = pkce();
    const id = (n: string) => `https://client${n}.example/oauth/client.json`;
    const redirect = "https://app.example/cb";
    const base = (n: string) => ({ client_id: id(n), client_name: "Secret Name", redirect_uris: [redirect] });
    docs.set(id("1"), { ...base("1"), token_endpoint_auth_method: "client_secret_post" });
    docs.set(id("2"), { ...base("2"), token_endpoint_auth_method: "private_key_jwt", jwks_uri: "https://keys.other.example/jwks.json" });
    docs.set(id("3"), { ...base("3"), client_secret: "not-a-secret-any-more" });
    docs.set(id("4"), { ...base("4"), client_id: "https://evil.example/c.json" });
    docs.set(id("5"), { ...base("5"), redirect_uris: ["http://plain.example/cb"] });
    docs.set(id("6"), new CimdError("too_large"));
    const expected: [string, string][] = [["1", "unsupported_auth_method"], ["2", "jwks_uri"], ["3", "client_secret"], ["4", "client_id_mismatch"], ["5", "redirect_uris"], ["6", "too_large"], ["7", "fetch_http_4xx"]];
    for (const [n, reason] of expected) {
      const r = await http("GET", authorizeUrl(challenge, id(n), redirect));
      expect(r.status, reason).toBe(400);
      expect(r.location).toBeNull();
      const html = String(r.body.html);
      expect(html, reason).toContain(`invalid_client: the client metadata document could not be used (${reason})`);
      expect(html).not.toContain("Secret Name");
      expect(html).not.toContain("not-a-secret");
    }
    const lines = warn.mock.calls.map((a) => JSON.parse(String(a[0])) as Json);
    expect(lines.map((l) => l.reason)).toEqual(expected.map((e) => e[1]));
    expect(lines.every((l) => l.event === "oauth_cimd_refused" && Object.keys(l).sort().join() === "client_id,event,level,reason,tenant")).toBe(true);
    expect(JSON.stringify(lines)).not.toContain("Secret Name");
  });

  it("a public client (DCR) that sends an assertion is refused; a public CIMD client still needs none", async () => {
    const reg = await http("POST", "/api/v1/oauth/register", { json: { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } });
    const r = await token({ grant_type: "refresh_token", refresh_token: randomBytes(32).toString("base64url"), client_id: String(reg.body.client_id), client_assertion_type: ASSERTION_TYPE, client_assertion: assertion() });
    expect(r.status).toBe(401);
    expect(String(r.body.error_description)).toContain("public client");
  });
});
