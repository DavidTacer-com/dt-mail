import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { csrfTokenOf, tokenHash } from "../auth/tokens.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { CIMD_FETCHER, CimdError, type CimdFetcher, type ClientMetadata } from "./cimd.js";
import { OauthService } from "./oauth.service.js";

// TASK-042-1 (ADR-068): the authorization server end to end over HTTP, on its own database. Tokens, codes and names in
// this file are synthetic; nothing reaches a real host (CIMD documents come from the stand-in fetcher below).

const CIMD_URL = "https://client.example/oauth/client.json";
const cimdDocs = new Map<string, ClientMetadata | "fail">();
let cimdFetches = 0;
const fetcher: CimdFetcher = async (id) => {
  cimdFetches += 1;
  const doc = cimdDocs.get(id);
  if (!doc || doc === "fail") throw new CimdError("fetch_http_4xx");
  return doc;
};

let t: IntApp;
let origin = "";
beforeAll(async () => {
  t = await createIntApp([], { realAuth: true, overrides: [[CIMD_FETCHER, fetcher]] });
  origin = t.url.replace(/\/$/, "");
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
let ipN = 0;
async function http(method: string, path: string, opts: { json?: unknown; form?: Record<string, string>; cookie?: string; csrf?: boolean; bearer?: string; ip?: string } = {}) {
  const headers: Record<string, string> = { "X-Forwarded-For": opts.ip ?? `10.9.${Math.floor(++ipN / 250) % 250}.${ipN % 250}` };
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
    if (opts.csrf !== false) headers["X-CSRF-Token"] = csrfTokenOf(opts.cookie);
  }
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${origin}${path}`, { method, headers, redirect: "manual", ...(body !== undefined ? { body } : {}) });
  const text = await res.text();
  let parsed: Json;
  try {
    parsed = text ? (JSON.parse(text) as Json) : {};
  } catch {
    parsed = { html: text };
  }
  return { status: res.status, location: res.headers.get("location"), headers: res.headers, body: parsed };
}

/** A signed-in web user: a cookie session written directly (sign-in itself is covered by its own tests). */
async function webUser(tenantId?: string) {
  const mailboxId = await createTestMailbox(t.t.db, tenantId ? { tenantId } : {});
  const mb = await t.t.db.selectFrom("mailboxes").select(["user_id", "tenant_id"]).where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const cookie = randomBytes(32).toString("base64url");
  await t.t.db
    .insertInto("sessions")
    .values({ tenant_id: mb.tenant_id, user_id: mb.user_id, token_hash: tokenHash(cookie), user_agent: null, last_seen_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), device_id: null, replaced_by: null })
    .execute();
  return { userId: mb.user_id, tenantId: mb.tenant_id, mailboxId, cookie };
}

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function registerClient(extra: Json = {}) {
  const r = await http("POST", "/api/v1/oauth/register", { json: { client_name: "Claude", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], ...extra } });
  expect(r.status).toBe(201);
  return String(r.body.client_id);
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", scope: "mail.read drafts.write offline_access", resource: `${origin}/api/mcp`, ...extra });
  return `/api/v1/oauth/authorize?${q}`;
}

/** Authorize → consent (approve) → code. */
async function getCode(user: { cookie: string }, clientId: string, challenge: string, scopes?: string[]) {
  const a = await http("GET", authorizeUrl(clientId, challenge));
  expect(a.status).toBe(302);
  const r = new URL(a.location!).searchParams.get("r")!;
  expect(new URL(a.location!).pathname).toBe("/oauth/consent");
  const d = await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: user.cookie, json: { approve: true, ...(scopes ? { scopes } : {}) } });
  expect(d.status).toBe(200);
  const to = new URL(String(d.body.redirectTo));
  expect(to.origin + to.pathname).toBe(REDIRECT);
  expect(to.searchParams.get("state")).toBe("st-1");
  expect(to.searchParams.get("iss")).toBe(origin);
  return to.searchParams.get("code")!;
}

async function connect(user: { cookie: string }, scopes?: string[]) {
  const clientId = await registerClient();
  const { verifier, challenge } = pkce();
  const code = await getCode(user, clientId, challenge, scopes);
  const tok = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: `${origin}/api/mcp` } });
  expect(tok.status).toBe(200);
  return { clientId, tokens: tok.body as { access_token: string; refresh_token: string; scope: string; expires_in: number } };
}

const service = () => t.app.get(OauthService);
const verify = (token: string, tenantId = "00000000-0000-4000-8000-000000000001") => service().verifyAccessToken(tenantId, origin, token);

describe("metadata", () => {
  it("serves the resource and authorization server documents for the request's origin", async () => {
    const prm = await http("GET", "/api/v1/oauth/metadata/protected-resource");
    expect(prm.body).toMatchObject({ resource: `${origin}/api/mcp`, authorization_servers: [origin] });
    const as = await http("GET", "/api/v1/oauth/metadata/authorization-server");
    expect(as.body).toMatchObject({ issuer: origin, token_endpoint: `${origin}/api/v1/oauth/token`, code_challenge_methods_supported: ["S256"] });
  });
});

describe("dynamic client registration", () => {
  it("registers a public client and ignores a requested secret method", async () => {
    const r = await http("POST", "/api/v1/oauth/register", { json: { client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_post" } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ client_id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), token_endpoint_auth_method: "none", application_type: "web" });
    expect(r.body).not.toHaveProperty("client_secret");
  });

  it("refuses bad redirect URIs and web clients on loopback; a loopback-only client is native", async () => {
    for (const uris of [[], ["http://evil.example/cb"], ["https://a.example/cb#x"], ["myapp://cb"], Array(11).fill(REDIRECT)]) {
      const r = await http("POST", "/api/v1/oauth/register", { json: { redirect_uris: uris } });
      expect(r.status, JSON.stringify(uris)).toBe(400);
      expect(r.body.error).toBe("invalid_redirect_uri");
    }
    expect((await http("POST", "/api/v1/oauth/register", { json: { redirect_uris: ["http://localhost/cb"], application_type: "web" } })).body.error).toBe("invalid_redirect_uri");
    const native = await http("POST", "/api/v1/oauth/register", { json: { redirect_uris: ["http://127.0.0.1/cb"] } });
    expect(native.body).toMatchObject({ application_type: "native" });
  });

  it("limits registrations per address to 10 an hour", async () => {
    const ip = "10.77.0.1";
    for (let i = 0; i < 10; i++) expect((await http("POST", "/api/v1/oauth/register", { ip, json: { redirect_uris: [REDIRECT] } })).status).toBe(201);
    const over = await http("POST", "/api/v1/oauth/register", { ip, json: { redirect_uris: [REDIRECT] } });
    expect(over.status).toBe(429);
    expect((await http("POST", "/api/v1/oauth/register", { ip: "10.77.0.2", json: { redirect_uris: [REDIRECT] } })).status).toBe(201);
  });
});

describe("authorization request", () => {
  it("never redirects for an unknown client or an unregistered redirect URI", async () => {
    const { challenge } = pkce();
    const unknown = await http("GET", authorizeUrl("no-such-client", challenge));
    expect(unknown.status).toBe(400);
    expect(unknown.location).toBeNull();
    const clientId = await registerClient();
    const other = await http("GET", authorizeUrl(clientId, challenge, { redirect_uri: "https://evil.example/cb" }));
    expect(other.status).toBe(400);
    expect(other.location).toBeNull();
    expect(String(other.body.html)).not.toContain("evil.example");
  });

  it("sends PKCE, response type and resource errors back to the client", async () => {
    const clientId = await registerClient();
    const { challenge } = pkce();
    const cases: [Record<string, string>, string][] = [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://other.example/api/mcp" }, "invalid_target"],
    ];
    for (const [extra, error] of cases) {
      const r = await http("GET", authorizeUrl(clientId, challenge, extra));
      expect(r.status).toBe(302);
      const to = new URL(r.location!);
      expect(to.origin + to.pathname).toBe(REDIRECT);
      expect(to.searchParams.get("error"), JSON.stringify(extra)).toBe(error);
      expect(to.searchParams.get("iss")).toBe(origin);
    }
    const noMethod = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge });
    expect(new URL((await http("GET", `/api/v1/oauth/authorize?${noMethod}`)).location!).searchParams.get("error")).toBe("invalid_request");
  });
});

describe("consent", () => {
  it("shows the request to its first user only; others get 404; a bearer token cannot decide", async () => {
    const ana = await webUser();
    const bor = await webUser();
    const clientId = await registerClient();
    const a = await http("GET", authorizeUrl(clientId, pkce().challenge));
    const r = new URL(a.location!).searchParams.get("r")!;
    const shown = await http("GET", `/api/v1/oauth/requests/${r}`, { cookie: ana.cookie });
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({ clientName: "Claude", kind: "dcr", redirectHost: "claude.ai", loopbackOnly: false, scopes: ["mail.read", "drafts.write"], mailboxCount: 1 });
    expect((await http("GET", `/api/v1/oauth/requests/${r}`, { cookie: bor.cookie })).status).toBe(404);
    // A client that asks for no scope (or only unknown ones) is offered every scope; the user unticks on the consent page.
    for (const scope of ["", "offline_access", "profile"]) {
      const n = await http("GET", authorizeUrl(clientId, pkce().challenge, { scope }));
      const rn = new URL(n.location!).searchParams.get("r")!;
      const offered = await http("GET", `/api/v1/oauth/requests/${rn}`, { cookie: ana.cookie });
      expect(offered.body).toMatchObject({ scopes: ["mail.read", "drafts.write", "settings.signature", "settings.auto_reply", "mail.send"] });
    }
    expect((await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: bor.cookie, json: { approve: true } })).status).toBe(404);
    // CSRF header missing → 403; nothing decided.
    expect((await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: ana.cookie, csrf: false, json: { approve: true } })).status).toBe(403);
    // Not signed in → 401.
    expect((await http("GET", `/api/v1/oauth/requests/${r}`)).status).toBe(401);
    const { tokens } = await connect(ana);
    expect((await http("GET", `/api/v1/oauth/requests/${r}`, { bearer: tokens.access_token })).status).toBe(401);
    // Deny: access_denied back to the client, the request is used up.
    const d = await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: ana.cookie, json: { approve: false } });
    expect(new URL(String(d.body.redirectTo)).searchParams.get("error")).toBe("access_denied");
    expect((await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: ana.cookie, json: { approve: true } })).status).toBe(404);
  });

  it("narrows scopes, always keeps mail.read, and refuses scopes that were not requested", async () => {
    const ana = await webUser();
    const { tokens } = await connect(ana, []);
    expect(tokens.scope).toBe("mail.read");
    const clientId = await registerClient();
    const a = await http("GET", authorizeUrl(clientId, pkce().challenge));
    const r = new URL(a.location!).searchParams.get("r")!;
    const wider = await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: ana.cookie, json: { approve: true, scopes: ["settings.signature"] } });
    expect(wider.status).toBe(400);
  });

  it("marks a client whose redirects are all loopback", async () => {
    const ana = await webUser();
    const reg = await http("POST", "/api/v1/oauth/register", { json: { client_name: "CLI", redirect_uris: ["http://127.0.0.1/callback"] } });
    const q = new URLSearchParams({ response_type: "code", client_id: String(reg.body.client_id), redirect_uri: "http://127.0.0.1:53111/callback", code_challenge: pkce().challenge, code_challenge_method: "S256" });
    const a = await http("GET", `/api/v1/oauth/authorize?${q}`);
    expect(a.status).toBe(302);
    const r = new URL(a.location!, origin).searchParams.get("r")!;
    expect((await http("GET", `/api/v1/oauth/requests/${r}`, { cookie: ana.cookie })).body).toMatchObject({ loopbackOnly: true, redirectHost: "127.0.0.1:53111" });
  });
});

describe("token endpoint", () => {
  it("issues 15-minute access tokens and refresh tokens; a code works once, a second use revokes the grant", async () => {
    const ana = await webUser();
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const code = await getCode(ana, clientId, challenge);
    const form = { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId };
    const tok = await http("POST", "/api/v1/oauth/token", { form });
    expect(tok.status).toBe(200);
    expect(tok.headers.get("cache-control")).toBe("no-store");
    expect(tok.body).toMatchObject({ token_type: "Bearer", expires_in: 900, scope: "mail.read drafts.write" });
    const access = String(tok.body.access_token);
    expect(await verify(access)).toMatchObject({ userId: ana.userId, scopes: ["mail.read", "drafts.write"] });
    const again = await http("POST", "/api/v1/oauth/token", { form });
    expect(again.body.error).toBe("invalid_grant");
    expect(await verify(access)).toBeNull();
    expect((await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: String(tok.body.refresh_token), client_id: clientId } })).body.error).toBe("invalid_grant");
  });

  it("refuses a wrong verifier, redirect URI, client or resource, and an expired code", async () => {
    const ana = await webUser();
    const clientId = await registerClient();
    const otherClient = await registerClient();
    const bad: [Record<string, string>, string][] = [
      [{ code_verifier: randomBytes(48).toString("base64url") }, "invalid_grant"],
      [{ redirect_uri: `${REDIRECT}/x` }, "invalid_grant"],
      [{ client_id: otherClient }, "invalid_grant"],
      [{ resource: "https://other.example/api/mcp" }, "invalid_target"],
      [{ code_verifier: "short" }, "invalid_request"],
    ];
    for (const [extra, error] of bad) {
      const { verifier, challenge } = pkce();
      const code = await getCode(ana, clientId, challenge);
      const r = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, ...extra } });
      expect(r.body.error, JSON.stringify(extra)).toBe(error);
    }
    const { verifier, challenge } = pkce();
    const code = await getCode(ana, clientId, challenge);
    await t.t.db.updateTable("oauth_codes").set({ expires_at: new Date(Date.now() - 1000) }).where("used_at", "is", null).execute();
    expect((await http("POST", "/api/v1/oauth/token", { form: { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId } })).body.error).toBe("invalid_grant");
    expect((await http("POST", "/api/v1/oauth/token", { form: { grant_type: "password", username: "x", password: "y" } })).body.error).toBe("unsupported_grant_type");
  });

  it("rotates refresh tokens; the old one works within 30 s, after that its use revokes the grant", async () => {
    const ana = await webUser();
    const { clientId, tokens } = await connect(ana);
    const r1 = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId } });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(tokens.refresh_token);
    // Lost response: the same token again inside the grace time. The first successor pair is revoked, so the grant
    // keeps one live chain (no fork).
    const r2 = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId } });
    expect(r2.status).toBe(200);
    expect(await verify(String(r1.body.access_token))).toBeNull();
    expect(await verify(String(r2.body.access_token))).not.toBeNull();
    expect((await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: String(r1.body.refresh_token), client_id: clientId } })).body.error).toBe("invalid_grant");
    // Narrowing works, widening does not.
    const narrow = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: String(r2.body.refresh_token), client_id: clientId, scope: "mail.read" } });
    expect(narrow.body.scope).toBe("mail.read");
    const wide = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: String(narrow.body.refresh_token), client_id: clientId, scope: "mail.read settings.signature" } });
    expect(wide.body.error).toBe("invalid_scope");
    // Past the grace time the old token is theft: the grant and every token of it go.
    await t.t.db.updateTable("oauth_tokens").set({ rotated_at: new Date(Date.now() - 60_000) }).where("rotated_at", "is not", null).execute();
    const stolen = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId } });
    expect(stolen.body.error).toBe("invalid_grant");
    expect(await verify(String(narrow.body.access_token))).toBeNull();
    expect((await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: String(narrow.body.refresh_token), client_id: clientId } })).body.error).toBe("invalid_grant");
    const grant = await t.t.db.selectFrom("oauth_grants").select("revoked_reason").where("user_id", "=", ana.userId).executeTakeFirstOrThrow();
    expect(grant.revoked_reason).toBe("token_reuse");
  });

  it("stores only hashes of tokens and codes", async () => {
    const ana = await webUser();
    const { tokens } = await connect(ana);
    const rows = await t.t.db.selectFrom("oauth_tokens").select("token_hash").execute();
    for (const r of rows) expect(r.token_hash.toString("base64url")).not.toBe(tokens.access_token);
    const dump = JSON.stringify(await t.t.db.selectFrom("oauth_tokens").selectAll().execute());
    expect(dump).not.toContain(tokens.access_token);
    expect(dump).not.toContain(tokens.refresh_token);
  });
});

describe("tokens are bound to user, tenant and resource", () => {
  it("an MCP access token is no session for /api/v1, and is not valid on another tenant's host", async () => {
    const ana = await webUser();
    const { tokens } = await connect(ana);
    expect((await http("GET", "/api/v1/me", { bearer: tokens.access_token })).status).toBe(401);
    expect((await http("GET", "/api/v1/connected-apps", { bearer: tokens.access_token })).status).toBe(401);
    const { id: other } = await t.t.db.insertInto("tenants").values({ name: "Other", slug: `o-${randomBytes(3).toString("hex")}`, primary_domain: "other.test" }).returning("id").executeTakeFirstOrThrow();
    expect(await verify(tokens.access_token, other)).toBeNull();
    expect(await service().verifyAccessToken(ana.tenantId, "https://other.test", tokens.access_token)).toBeNull();
    // The other tenant's host cannot redeem this tenant's refresh token either.
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: "x" }).toString();
      const req = request(`${origin}/api/v1/oauth/token`, { method: "POST", headers: { Host: "other.test", "Content-Type": "application/x-www-form-urlencoded" } }, (r) => {
        let text = "";
        r.on("data", (c) => (text += c));
        r.on("end", () => resolve({ status: r.statusCode!, body: text }));
      });
      req.on("error", reject);
      req.end(body);
    });
    expect(res.status).toBe(401); // invalid_client: the client is unknown on that tenant
    expect(await verify(tokens.access_token, ana.tenantId)).not.toBeNull();
  });

  it("a suspended user's tokens stop working", async () => {
    const ana = await webUser();
    const { tokens } = await connect(ana);
    await t.t.db.updateTable("users").set({ status: "suspended" }).where("id", "=", ana.userId).execute();
    expect(await verify(tokens.access_token)).toBeNull();
  });
});

describe("connected apps and revocation", () => {
  it("lists the caller's apps only; revoking one stops its tokens at once; another user's id is 404", async () => {
    const ana = await webUser();
    const bor = await webUser();
    const { tokens } = await connect(ana);
    const list = await http("GET", "/api/v1/connected-apps", { cookie: ana.cookie });
    expect(list.body).toMatchObject({ connectorUrl: `${origin}/api/mcp`, items: [{ clientName: "Claude", redirectHost: "claude.ai", scopes: ["mail.read", "drafts.write"], lastUsedAt: expect.any(String) }] });
    expect((await http("GET", "/api/v1/connected-apps", { cookie: bor.cookie })).body.items).toEqual([]);
    const id = String((list.body.items as Json[])[0]!.id);
    expect((await http("DELETE", `/api/v1/connected-apps/${id}`, { cookie: bor.cookie })).status).toBe(404);
    expect(await verify(tokens.access_token)).not.toBeNull();
    expect((await http("DELETE", `/api/v1/connected-apps/${id}`, { cookie: ana.cookie })).status).toBe(204);
    expect(await verify(tokens.access_token)).toBeNull();
    expect((await http("GET", "/api/v1/connected-apps", { cookie: ana.cookie })).body.items).toEqual([]);
  });

  it("connecting the same app again replaces the earlier connection; other apps and users keep theirs", async () => {
    const ana = await webUser();
    const bor = await webUser();
    const first = await connect(ana);
    const borApp = await connect(bor);
    // Claude's Disconnect + Connect registers a new client each time: same name, same redirect host.
    const second = await connect(ana);
    expect(await verify(first.tokens.access_token)).toBeNull();
    expect(await verify(second.tokens.access_token)).not.toBeNull();
    expect(await verify(borApp.tokens.access_token)).not.toBeNull();
    const items = (await http("GET", "/api/v1/connected-apps", { cookie: ana.cookie })).body.items as Json[];
    expect(items).toHaveLength(1);
    // Another app (another name) is a separate connection.
    const otherId = await registerClient({ client_name: "Other AI" });
    const { challenge, verifier } = pkce();
    const code = await getCode(ana, otherId, challenge);
    const tok = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: otherId, resource: `${origin}/api/mcp` } });
    expect(tok.status).toBe(200);
    expect(await verify(second.tokens.access_token)).not.toBeNull();
    expect(((await http("GET", "/api/v1/connected-apps", { cookie: ana.cookie })).body.items as Json[]).length).toBe(2);
  });

  it("RFC 7009: revoking a refresh token ends the grant; an access token only itself; unknown tokens are fine", async () => {
    const ana = await webUser();
    const a = await connect(ana);
    expect((await http("POST", "/api/v1/oauth/revoke", { form: { token: a.tokens.access_token } })).status).toBe(200);
    expect(await verify(a.tokens.access_token)).toBeNull();
    const r = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "refresh_token", refresh_token: a.tokens.refresh_token, client_id: a.clientId } });
    expect(r.status).toBe(200);
    expect((await http("POST", "/api/v1/oauth/revoke", { form: { token: String(r.body.refresh_token) } })).status).toBe(200);
    expect(await verify(String(r.body.access_token))).toBeNull();
    expect((await http("POST", "/api/v1/oauth/revoke", { form: { token: "nonsense" } })).status).toBe(200);
  });
});

describe("client ID metadata documents", () => {
  it("uses the document's redirect URIs, caches it, and refuses a document that cannot be fetched", async () => {
    const ana = await webUser();
    cimdDocs.set(CIMD_URL, { clientName: "Claude Code", redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"], applicationType: "native", maxAge: 3600, auth: { method: "none" } });
    const { verifier, challenge } = pkce();
    const q = new URLSearchParams({ response_type: "code", client_id: CIMD_URL, redirect_uri: "http://localhost:49152/callback", code_challenge: challenge, code_challenge_method: "S256" });
    const before = cimdFetches;
    const a = await http("GET", `/api/v1/oauth/authorize?${q}`);
    expect(a.status).toBe(302);
    const r = new URL(a.location!).searchParams.get("r")!;
    expect((await http("GET", `/api/v1/oauth/requests/${r}`, { cookie: ana.cookie })).body).toMatchObject({ clientName: "Claude Code", kind: "cimd", loopbackOnly: true });
    const d = await http("POST", `/api/v1/oauth/requests/${r}/decision`, { cookie: ana.cookie, json: { approve: true } });
    const code = new URL(String(d.body.redirectTo)).searchParams.get("code")!;
    const tok = await http("POST", "/api/v1/oauth/token", { form: { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: "http://localhost:49152/callback", client_id: CIMD_URL } });
    expect(tok.status).toBe(200);
    expect(cimdFetches - before).toBe(1); // cached for the token request
    // An unregistered redirect for that document: no redirect.
    const evil = new URLSearchParams({ response_type: "code", client_id: CIMD_URL, redirect_uri: "https://evil.example/cb", code_challenge: challenge, code_challenge_method: "S256" });
    expect((await http("GET", `/api/v1/oauth/authorize?${evil}`)).status).toBe(400);
    cimdDocs.set("https://broken.example/c.json", "fail");
    const broken = new URLSearchParams({ response_type: "code", client_id: "https://broken.example/c.json", redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" });
    expect((await http("GET", `/api/v1/oauth/authorize?${broken}`)).status).toBe(400);
  });
});
