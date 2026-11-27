import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIntApp, type IntApp } from "../int.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp([], { realAuth: true });
  const { id } = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: FIXTURE_DOMAIN, mail_server_id: id }).execute();
});
afterAll(async () => {
  await t.close();
});

let n = 0;
const address = (p: string) => `${p}-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
type Json = Record<string, unknown> & { error?: { code: string } };

async function call(method: string, path: string, opts: { body?: unknown; bearer?: string; cookie?: string; csrf?: string } = {}) {
  const headers: Record<string, string> = { "X-Forwarded-For": `10.8.0.${++n % 250}` };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.cookie) headers.Cookie = `__Host-dt_session=${opts.cookie}`;
  if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  const res = await fetch(`${t.url}/api/v1/${path}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  const text = await res.text();
  return { status: res.status, cookie: res.headers.get("set-cookie"), body: (text ? JSON.parse(text) : {}) as Json };
}
const nativeSignIn = (email: string, platform = "ios", password = mailEnv.password) => call("POST", "auth/token", { body: { email, password, platform, deviceName: "Test phone" } });
const webSignIn = async (email: string) => {
  const r = await call("POST", "auth/sign-in", { body: { email, password: mailEnv.password } });
  return { ...r, token: /__Host-dt_session=([^;]*)/.exec(r.cookie ?? "")?.[1] ?? "" };
};

describe("native tokens (ADR-013)", () => {
  it("POST /auth/token returns a token pair and no cookie; the access token works on /me without CSRF", async () => {
    const r = await nativeSignIn(address("n1"));
    expect(r.status).toBe(200);
    expect(r.cookie).toBeNull();
    expect(r.body).toMatchObject({ created: true, deviceId: expect.any(String), accessToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    const access = Date.parse(String(r.body.accessExpiresAt)) - Date.now();
    const refresh = Date.parse(String(r.body.refreshExpiresAt)) - Date.now();
    expect(access).toBeGreaterThan(14 * 60_000);
    expect(access).toBeLessThanOrEqual(15 * 60_000);
    expect(refresh).toBeGreaterThan(59 * 86_400_000);
    const me = await call("GET", "me", { bearer: String(r.body.accessToken) });
    expect(me).toMatchObject({ status: 200, body: { userId: r.body.userId, csrfToken: null } });
    const device = await t.t.db.selectFrom("devices").select(["platform", "name"]).where("id", "=", String(r.body.deviceId)).executeTakeFirstOrThrow();
    expect(device).toEqual({ platform: "ios", name: "Test phone" });
    // A mutating bearer request needs no CSRF token.
    expect((await call("POST", "auth/sign-out", { bearer: String(r.body.accessToken) })).status).toBe(204);
  });

  it("tokens are not interchangeable: refresh or cookie tokens are no bearer, an access token is no cookie", async () => {
    const native = await nativeSignIn(address("n2"));
    const web = await webSignIn(address("n2w"));
    expect((await call("GET", "me", { bearer: String(native.body.refreshToken) })).status).toBe(401);
    expect((await call("GET", "me", { bearer: web.token })).status).toBe(401);
    expect((await call("GET", "me", { cookie: String(native.body.accessToken) })).status).toBe(401);
    // With an Authorization header the cookie is ignored, even a valid one.
    expect((await call("GET", "me", { cookie: web.token, bearer: "x" })).status).toBe(401);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(native.body.accessToken) } })).status).toBe(401);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: web.token } })).status).toBe(401);
  });

  it("refresh rotates: a new pair, the old refresh token is spent; reusing it revokes the whole device", async () => {
    const first = await nativeSignIn(address("n3"));
    const second = await call("POST", "auth/refresh", { body: { refreshToken: String(first.body.refreshToken) } });
    expect(second.status).toBe(200);
    expect(second.body.refreshToken).not.toBe(first.body.refreshToken);
    expect((await call("GET", "me", { bearer: String(second.body.accessToken) })).status).toBe(200);
    // The first access token stays valid until it expires (rotation does not revoke it).
    expect((await call("GET", "me", { bearer: String(first.body.accessToken) })).status).toBe(200);
    // Reuse of the spent refresh token: 401, and every token of the device dies.
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(first.body.refreshToken) } })).status).toBe(401);
    expect((await call("GET", "me", { bearer: String(second.body.accessToken) })).status).toBe(401);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(second.body.refreshToken) } })).status).toBe(401);
    const device = await t.t.db.selectFrom("devices").select("revoked_at").where("id", "=", String(first.body.deviceId)).executeTakeFirstOrThrow();
    expect(device.revoked_at).not.toBeNull();
    const audit = await t.t.db.selectFrom("audit_log").select("action").where("target", "=", `device:${String(first.body.deviceId)}`).execute();
    expect(audit.map((a) => a.action)).toEqual(["device.revoked_reuse"]);
  });

  it("expired access and refresh tokens are refused; a malformed refresh body is 400", async () => {
    const r = await nativeSignIn(address("n4"));
    await sql`update sessions set expires_at = now() - interval '1 second', max_expires_at = now() - interval '1 second', created_at = now() - interval '1 hour'
      where kind = 'access' and device_id = ${String(r.body.deviceId)}`.execute(t.t.db);
    expect((await call("GET", "me", { bearer: String(r.body.accessToken) })).status).toBe(401);
    // The refresh token still works and gives a fresh access token…
    const again = await call("POST", "auth/refresh", { body: { refreshToken: String(r.body.refreshToken) } });
    expect(again.status).toBe(200);
    // …until it expires itself.
    await sql`update sessions set expires_at = now() - interval '1 second', created_at = now() - interval '61 days'
      where kind = 'refresh' and revoked_at is null and device_id = ${String(r.body.deviceId)}`.execute(t.t.db);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(again.body.refreshToken) } })).status).toBe(401);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: "short" } })).status).toBe(400);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: "x".repeat(43), extra: 1 } })).status).toBe(400);
  });

  it("rejects the web platform and unknown platforms; the same rate limit applies", async () => {
    expect((await nativeSignIn(address("n5"), "web")).status).toBe(400);
    expect((await nativeSignIn(address("n5"), "symbian")).status).toBe(400);
    const email = address("n6");
    for (let i = 0; i < 3; i++) expect((await nativeSignIn(email, "ios", "Wrong-Marker-55aa")).status).toBe(401);
    expect((await nativeSignIn(email)).status).toBe(429);
  }, 30_000);
});

describe("devices", () => {
  it("lists the user's live devices with the current one marked; revoking another signs it out everywhere", async () => {
    const email = address("d1");
    const web = await webSignIn(email);
    const phone = await nativeSignIn(email, "android");
    const list = await call("GET", "devices", { cookie: web.token });
    expect(list.status).toBe(200);
    const items = list.body.items as { id: string; platform: string; current: boolean }[];
    expect(items.map((d) => [d.platform, d.current]).sort()).toEqual([["android", false], ["web", true]]);
    const phoneId = String(phone.body.deviceId);
    // Cookie requests need CSRF for DELETE.
    expect((await call("DELETE", `devices/${phoneId}`, { cookie: web.token })).status).toBe(403);
    expect((await call("DELETE", `devices/${phoneId}`, { cookie: web.token, csrf: String(web.body.csrfToken) })).status).toBe(204);
    expect((await call("GET", "me", { bearer: String(phone.body.accessToken) })).status).toBe(401);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(phone.body.refreshToken) } })).status).toBe(401);
    expect(((await call("GET", "devices", { cookie: web.token })).body.items as unknown[]).length).toBe(1);
    // Already revoked → 404.
    expect((await call("DELETE", `devices/${phoneId}`, { cookie: web.token, csrf: String(web.body.csrfToken) })).status).toBe(404);
  });

  it("user B cannot see or revoke user A's devices, and A's device keeps working", async () => {
    const a = await nativeSignIn(address("da"));
    const b = await nativeSignIn(address("db"));
    const bList = (await call("GET", "devices", { bearer: String(b.body.accessToken) })).body.items as { id: string }[];
    expect(bList.map((d) => d.id)).toEqual([b.body.deviceId]);
    expect((await call("DELETE", `devices/${String(a.body.deviceId)}`, { bearer: String(b.body.accessToken) })).status).toBe(404);
    expect((await call("GET", "me", { bearer: String(a.body.accessToken) })).status).toBe(200);
    const row = await t.t.db.selectFrom("devices").select("revoked_at").where("id", "=", String(a.body.deviceId)).executeTakeFirstOrThrow();
    expect(row.revoked_at).toBeNull();
    expect((await call("DELETE", "devices/not-a-uuid", { bearer: String(b.body.accessToken) })).status).toBe(400);
  });

  it("revoking the current web device clears the cookie; native sign-out spends the refresh token", async () => {
    const web = await webSignIn(address("d2"));
    const me = (await call("GET", "devices", { cookie: web.token })).body.items as { id: string }[];
    const del = await call("DELETE", `devices/${me[0]!.id}`, { cookie: web.token, csrf: String(web.body.csrfToken) });
    expect(del.status).toBe(204);
    expect(del.cookie).toMatch(/^__Host-dt_session=; Path=\/; Max-Age=0/);
    const phone = await nativeSignIn(address("d3"));
    expect((await call("POST", "auth/sign-out", { bearer: String(phone.body.accessToken) })).status).toBe(204);
    expect((await call("POST", "auth/refresh", { body: { refreshToken: String(phone.body.refreshToken) } })).status).toBe(401);
  });
});
