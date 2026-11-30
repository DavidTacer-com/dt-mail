import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, readCredential, Vault } from "@dt-mail/vault";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { IMAP_LOGIN, imapLogin, type ImapLogin } from "./imap-login.js";
import { MX_LOOKUP } from "./sign-in.service.js";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { tokenHash } from "./tokens.js";

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));

// Dovecot delays every failed login (about 2 s), so wrong passwords are answered by a fake that only knows the fixture
// password; right passwords still go to the real server. Tests that need the real failure use realLogin.
const logins = { n: 0 };
const fastLogin: ImapLogin = async (endpoint, user, password) => {
  logins.n += 1;
  if (password === mailEnv.password) return imapLogin(endpoint, user, password);
  await new Promise((r) => setTimeout(r, 150)); // a slow "no", so parallel requests overlap
  return "invalid_credentials";
};
const mxLookup = async (domain: string) => {
  if (domain === "dnsfail.example") throw Object.assign(new Error("dns"), { code: "ESERVFAIL" });
  return [];
};

let t: IntApp;
let otherTenant: string;
beforeAll(async () => {
  t = await createIntApp([], { realAuth: true, overrides: [[IMAP_LOGIN, fastLogin], [MX_LOOKUP, mxLookup]] });
  // Local Dovecot as the fixture domain's server (plain IMAP: tests run outside production).
  const { id } = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: FIXTURE_DOMAIN, mail_server_id: id }).execute();
  otherTenant = (await t.t.db.insertInto("tenants").values({ name: "Other", slug: "other", primary_domain: "mail.other.example" }).returning("id").executeTakeFirstOrThrow()).id;
  await t.t.db.insertInto("tenants").values({ name: "Gone", slug: "gone", primary_domain: "mail.gone.example", status: "suspended" }).execute();
});
afterAll(async () => {
  await t.close();
});

let ipN = 0;
/** Each test signs in from its own IP (X-Forwarded-For from loopback is trusted), so IP limits do not interfere. */
const freshIp = () => `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}`;
const freshAddress = (p = "u") => `${p}-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;

async function signIn(email: string, password = mailEnv.password, opts: { ip?: string; host?: string; headers?: Record<string, string>; body?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Forwarded-For": opts.ip ?? freshIp(), ...opts.headers };
  if (opts.host) headers.Host = opts.host;
  const res = await raw("POST", "/api/v1/auth/sign-in", headers, opts.body ?? JSON.stringify({ email, password }));
  const setCookie = res.headers["set-cookie"];
  const cookie = Array.isArray(setCookie) ? setCookie[0]! : (setCookie ?? null);
  const token = /__Host-dt_session=([^;]*)/.exec(cookie ?? "")?.[1];
  const retryAfter = res.headers["retry-after"];
  return { status: res.status, cookie, token, retryAfter: typeof retryAfter === "string" ? retryAfter : null, body: JSON.parse(res.text) as Record<string, unknown> & { error?: { code: string; message: string } } };
}
const authed = (token: string, extra: Record<string, string> = {}) => ({ Cookie: `__Host-dt_session=${token}`, ...extra });
/** node:http, because fetch does not let a test set the Host header. */
function raw(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${t.url}${path}`, { method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const me = async (token: string, host?: string) => {
  const res = await raw("GET", "/api/v1/me", { ...authed(token), ...(host ? { Host: host } : {}) });
  return { status: res.status, body: JSON.parse(res.text) as Record<string, unknown> & { mailboxes?: { address: string; primary: boolean }[] } };
};

describe("POST /api/v1/auth/sign-in", () => {
  it("first sign-in creates user, primary mailbox, sealed credential, device and session; sets the cookie", async () => {
    const email = freshAddress("first");
    const r = await signIn(email);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ created: true, userId: expect.any(String), mailboxId: expect.any(String), csrfToken: expect.any(String) });
    expect(r.cookie).toMatch(/^__Host-dt_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax$/);
    const db = t.t.db;
    const user = await db.selectFrom("users").selectAll().where("id", "=", String(r.body.userId)).executeTakeFirstOrThrow();
    expect(user.primary_mailbox_id).toBe(r.body.mailboxId);
    const mailbox = await db.selectFrom("mailboxes").selectAll().where("id", "=", String(r.body.mailboxId)).executeTakeFirstOrThrow();
    expect(mailbox).toMatchObject({ address: email, username: email, status: "active", user_id: user.id });
    expect(await readCredential(db, vault, { id: mailbox.credential_id!, tenantId: DEFAULT_TENANT_ID, userId: user.id })).toBe(mailEnv.password);
    const session = await db.selectFrom("sessions").selectAll().where("user_id", "=", user.id).executeTakeFirstOrThrow();
    expect(session.token_hash.equals(tokenHash(r.token!))).toBe(true);
    expect(session.max_expires_at!.getTime() - session.created_at.getTime()).toBeCloseTo(90 * 86_400_000, -4);
    expect(session.expires_at.getTime() - session.created_at.getTime()).toBeCloseTo(30 * 86_400_000, -4);
    const device = await db.selectFrom("devices").selectAll().where("id", "=", session.device_id!).executeTakeFirstOrThrow();
    expect(device).toMatchObject({ name: "Web browser", platform: "web", revoked_at: null });
    const audit = await db.selectFrom("audit_log").select(["action", "target"]).where("user_id", "=", user.id).orderBy("id").execute();
    expect(audit.map((a) => a.action)).toEqual(["user.created", "mailbox.created", "session.created"]);
    for (const a of audit) expect(a.target).not.toContain(email.split("@")[0]);
  });

  it("GET /me with the cookie; the next sign-in of the same address (any case) reuses the account", async () => {
    const email = freshAddress("Again");
    const first = await signIn(email);
    const mine = await me(first.token!);
    expect(mine).toMatchObject({ status: 200, body: { userId: first.body.userId, tenantId: DEFAULT_TENANT_ID, locale: "sl", csrfToken: first.body.csrfToken, mailboxes: [{ address: email, primary: true, status: "active" }] } });
    const second = await signIn(email.toLowerCase().replace(FIXTURE_DOMAIN, FIXTURE_DOMAIN.toUpperCase()));
    expect(second.body).toMatchObject({ created: false, userId: first.body.userId, mailboxId: first.body.mailboxId });
    expect(second.token).not.toBe(first.token);
    expect((await me(first.token!)).status).toBe(200); // the first session stays
    expect(await t.t.db.selectFrom("mailboxes").select("address").where(sql`lower(address)`, "=", email.toLowerCase()).execute()).toEqual([{ address: email }]);
  });

  it("a changed mailbox password: the next successful sign-in stores it and clears auth_failed (ADR-012)", async () => {
    const email = freshAddress("pw");
    const first = await signIn(email);
    const id = String(first.body.mailboxId);
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", id).execute();
    const before = await t.t.db.selectFrom("credentials as c").innerJoin("mailboxes as m", "m.credential_id", "c.id").select(["c.ciphertext"]).where("m.id", "=", id).executeTakeFirstOrThrow();
    await signIn(email);
    const after = await t.t.db.selectFrom("credentials as c").innerJoin("mailboxes as m", "m.credential_id", "c.id").select(["c.ciphertext", "m.status"]).where("m.id", "=", id).executeTakeFirstOrThrow();
    expect(after.status).toBe("active");
    expect(after.ciphertext.equals(before.ciphertext)).toBe(false);
  });

  it("a wrong password is refused by the real IMAP server (no fake)", async () => {
    expect(await imapLogin({ host: mailEnv.host, port: mailEnv.imapPort, tls: "none" }, freshAddress("real"), "Wrong-Marker-55aa")).toBe("invalid_credentials");
    expect(await imapLogin({ host: mailEnv.host, port: mailEnv.imapPort, tls: "none" }, freshAddress("real"), mailEnv.password)).toBe("ok");
    expect(await imapLogin({ host: mailEnv.host, port: 1, tls: "none" }, freshAddress("real"), mailEnv.password)).toBe("unavailable");
  });

  it("wrong password, unknown domain and a non-address all get the same 401; nothing is created", async () => {
    const users = Number((await t.t.db.selectFrom("users").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
    const bodies = [];
    for (const [email, pw] of [[freshAddress("wrong"), "Wrong-Marker-55aa"], ["x@unknown.example", mailEnv.password], ["not-an-address", mailEnv.password]] as const) {
      const r = await signIn(email, pw);
      expect(r.status, email).toBe(401);
      expect(r.cookie).toBeNull();
      bodies.push({ code: r.body.error!.code, message: r.body.error!.message });
    }
    expect(bodies).toEqual(Array(3).fill({ code: "unauthenticated", message: "Invalid email or password" }));
    expect(Number((await t.t.db.selectFrom("users").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n)).toBe(users);
  });

  it("login CSRF: only JSON, no cross-site Origin or Sec-Fetch-Site", async () => {
    const email = freshAddress("csrf");
    const form = await signIn(email, mailEnv.password, { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `email=${encodeURIComponent(email)}&password=${mailEnv.password}` });
    expect(form.status).toBe(400);
    expect(form.cookie).toBeNull();
    expect((await signIn(email, mailEnv.password, { headers: { "Content-Type": "text/plain" } })).status).toBe(400);
    for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }]) {
      const r = await signIn(email, mailEnv.password, { headers });
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(r.cookie).toBeNull();
    }
    const host = new URL(t.url).host;
    expect((await signIn(email, mailEnv.password, { headers: { Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json; charset=utf-8" } })).status).toBe(200);
  });

  it("an existing account cannot be entered through another server, a secondary mailbox or a suspended user (a secondary's address gets its own account)", async () => {
    // A mailbox of the fixture domain that belongs to another server profile (as after a forged MX answer).
    const elsewhere = freshAddress("elsewhere");
    const { id: other } = await t.t.db
      .insertInto("mail_servers")
      .values({ tenant_id: DEFAULT_TENANT_ID, name: `other-${elsewhere}`, imap_host: "imap.other.example", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.other.example", smtp_port: 465, smtp_tls: "implicit" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const mailbox = await createTestMailbox(t.t.db, { address: elsewhere });
    await t.t.db.updateTable("mailboxes").set({ mail_server_id: other, is_primary: true }).where("id", "=", mailbox).execute();
    const ownerOf = (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow()).user_id;
    await t.t.db.updateTable("users").set({ primary_mailbox_id: mailbox }).where("id", "=", ownerOf).execute();
    const credBefore = (await t.t.db.selectFrom("credentials as c").innerJoin("mailboxes as m", "m.credential_id", "c.id").select("c.ciphertext").where("m.id", "=", mailbox).executeTakeFirstOrThrow()).ciphertext;
    expect((await signIn(elsewhere)).status).toBe(401);
    const credAfter = (await t.t.db.selectFrom("credentials as c").innerJoin("mailboxes as m", "m.credential_id", "c.id").select("c.ciphertext").where("m.id", "=", mailbox).executeTakeFirstOrThrow()).ciphertext;
    expect(credAfter.equals(credBefore)).toBe(true);

    const secondary = freshAddress("secondary");
    const first = await signIn(secondary);
    // Now only a further mailbox of that account (neither primary nor sign-in identity, ADR-052): signing in with the
    // address creates its own account (ADR-037) and leaves the first account and its mailbox untouched.
    await t.t.db.updateTable("users").set({ primary_mailbox_id: null }).where("id", "=", String(first.body.userId)).execute();
    await t.t.db.updateTable("mailboxes").set({ is_primary: false, sign_in: false }).where("id", "=", String(first.body.mailboxId)).execute();
    const again = await signIn(secondary);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: true });
    expect(again.body.userId).not.toBe(first.body.userId);
    expect((await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", String(first.body.mailboxId)).executeTakeFirstOrThrow()).user_id).toBe(first.body.userId);

    const suspended = freshAddress("suspended");
    const s1 = await signIn(suspended);
    expect((await me(s1.token!)).status).toBe(200);
    await t.t.db.updateTable("users").set({ status: "suspended" }).where("id", "=", String(s1.body.userId)).execute();
    expect((await me(s1.token!)).status).toBe(401);
    expect((await signIn(suspended)).status).toBe(401);
  });

  it("rejects unknown properties and missing fields (400)", async () => {
    const res = await fetch(`${t.url}/api/v1/auth/sign-in`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "a@b.example", admin: true }) });
    expect(res.status).toBe(400);
  });
});

describe("rate limits (3 per address, 10 per IP, 15 minutes)", () => {
  it("the 4th attempt for an address is 429 with Retry-After, even with the right password and from another IP", async () => {
    const email = freshAddress("limit");
    for (let i = 0; i < 3; i++) expect((await signIn(email, "Wrong-Marker-55aa")).status).toBe(401);
    const blocked = await signIn(email, mailEnv.password);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error!.code).toBe("rate_limited");
    expect(Number(blocked.retryAfter)).toBeGreaterThan(800);
    expect(Number(blocked.retryAfter)).toBeLessThanOrEqual(900);
    expect(blocked.cookie).toBeNull();
    // The same address in other case counts together.
    expect((await signIn(email.replace(/^limit/, "LIMIT"), mailEnv.password)).status).toBe(429);
    // After the window it works again.
    await sql`update auth_attempts set at = at - interval '16 minutes'`.execute(t.t.db);
    expect((await signIn(email)).status).toBe(200);
  });

  it("2 failures then a success clear the address count", async () => {
    const email = freshAddress("clear");
    await signIn(email, "Wrong-Marker-55aa");
    await signIn(email, "Wrong-Marker-55aa");
    expect((await signIn(email)).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await signIn(email, "Wrong-Marker-55aa")).status).toBe(401);
    expect((await signIn(email)).status).toBe(200);
  });

  it("10 failures from one IP (different addresses) block that IP only", async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) expect((await signIn(freshAddress("ip"), "Wrong-Marker-55aa", { ip })).status).toBe(401);
    expect((await signIn(freshAddress("ip"), mailEnv.password, { ip })).status).toBe(429);
    expect((await signIn(freshAddress("ip"), mailEnv.password)).status).toBe(200);
  });

  it("parallel attempts count while in flight: 8 at once for one address reach IMAP at most 3 times", async () => {
    const email = freshAddress("burst");
    const before = logins.n;
    const results = await Promise.all(Array.from({ length: 8 }, () => signIn(email, "Wrong-Marker-55aa")));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 401)).toHaveLength(3);
    expect(statuses.filter((x) => x === 429)).toHaveLength(5);
    expect(logins.n - before).toBe(3);
  });

  it("a DNS failure is 503 and does not count: 11 from one IP, then that IP still signs in", async () => {
    const ip = freshIp();
    for (let i = 0; i < 11; i++) expect((await signIn("a@dnsfail.example", mailEnv.password, { ip })).status).toBe(503);
    expect((await signIn(freshAddress("afterdns"), mailEnv.password, { ip })).status).toBe(200);
  });

  it("stores only hashes: no address or IP in auth_attempts", async () => {
    const dump = await sql<{ t: string }>`select row_to_json(a)::text as t from auth_attempts a`.execute(t.t.db);
    for (const r of dump.rows) {
      expect(r.t).not.toContain(FIXTURE_DOMAIN);
      expect(r.t).not.toContain("10.9.");
    }
  });
});

describe("cookie sessions", () => {
  it("sign-out needs the CSRF header; afterwards the session is revoked", async () => {
    const r = await signIn(freshAddress("out"));
    const post = (headers: Record<string, string>) => fetch(`${t.url}/api/v1/auth/sign-out`, { method: "POST", headers });
    const noCsrf = await post(authed(r.token!));
    expect(noCsrf.status).toBe(403);
    expect(await noCsrf.json()).toMatchObject({ error: { code: "forbidden" } });
    expect((await post(authed(r.token!, { "X-CSRF-Token": "x".repeat(43) }))).status).toBe(403);
    const ok = await post(authed(r.token!, { "X-CSRF-Token": String(r.body.csrfToken) }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get("set-cookie")).toMatch(/^__Host-dt_session=; Path=\/; Max-Age=0/);
    expect((await me(r.token!)).status).toBe(401);
  });

  it("is refused when expired, past its absolute end, with a revoked device, or with a malformed or unknown cookie", async () => {
    const db = t.t.db;
    const cases: [string, (userId: string) => Promise<unknown>][] = [
      ["expired", (u) => db.updateTable("sessions").set({ expires_at: sql`now() - interval '1 second'`, created_at: sql`now() - interval '1 day'` }).where("user_id", "=", u).execute()],
      ["absolute end", (u) => sql`update sessions set created_at = now() - interval '2 days', max_expires_at = now() - interval '1 second', expires_at = now() - interval '2 seconds' where user_id = ${u}`.execute(db)],
      ["device revoked", (u) => db.updateTable("devices").set({ revoked_at: sql`now()` }).where("user_id", "=", u).execute()],
    ];
    for (const [label, breakIt] of cases) {
      const r = await signIn(freshAddress("exp"));
      expect((await me(r.token!)).status, label).toBe(200);
      await breakIt(String(r.body.userId));
      expect((await me(r.token!)).status, label).toBe(401);
    }
    expect((await me("not-a-token")).status).toBe(401);
    // A planted cookie of the same name first does not lock the user out.
    const good = await signIn(freshAddress("two"));
    const both = await raw("GET", "/api/v1/me", { Cookie: `__Host-dt_session=${"B".repeat(43)}; __Host-dt_session=${good.token}` });
    expect(both.status).toBe(200);
    expect(JSON.parse(both.text)).toMatchObject({ csrfToken: good.body.csrfToken });
    expect((await me("A".repeat(43))).status).toBe(401);
  });

  it("a session of one tenant is not valid on another tenant's host; a suspended tenant's host is 403", async () => {
    const r = await signIn(freshAddress("tenant"));
    expect((await me(r.token!, "mail.other.example")).status).toBe(401);
    expect((await me(r.token!, "MAIL.OTHER.EXAMPLE:443")).status).toBe(401);
    expect((await me(r.token!, "mail.other.example.")).status).toBe(401);
    expect((await signIn(freshAddress("gone"), mailEnv.password, { host: "mail.gone.example" })).status).toBe(403);
    // The other tenant has no profile for the fixture domain: no sign-in there.
    expect((await signIn(freshAddress("tenant"), mailEnv.password, { host: "mail.other.example" })).status).toBe(401);
    expect(otherTenant).toBeTruthy();
  });

  it("user B sees only B's mailboxes", async () => {
    const a = await signIn(freshAddress("a"));
    const b = await signIn(freshAddress("b"));
    const mineB = await me(b.token!);
    expect(mineB.body.mailboxes!.map((m) => m.address)).toEqual([expect.stringMatching(/^b-/)]);
    expect(mineB.body.userId).not.toBe(a.body.userId);
  });
});

describe("dependencies unavailable", () => {
  it("IMAP server unreachable → 503, no failure counted; vault missing → 503, nothing created", async () => {
    const { id } = await t.t.db
      .insertInto("mail_servers")
      .values({ tenant_id: DEFAULT_TENANT_ID, name: "down", imap_host: "127.0.0.1", imap_port: 1, imap_tls: "none", smtp_host: "127.0.0.1", smtp_port: 1, smtp_tls: "none" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: "down.example", mail_server_id: id }).execute();
    for (let i = 0; i < 4; i++) {
      const r = await signIn("a@down.example");
      expect(r.status).toBe(503);
      expect(r.body.error!.code).toBe("unavailable");
    }
    const saved = process.env.DT_VAULT_KEYS_FILE;
    process.env.DT_VAULT_KEYS_FILE = "/nonexistent/vault-keys";
    try {
      // A fresh app: the vault is loaded once per process and then kept.
      const fresh = await createIntApp([], { realAuth: true });
      try {
        const { id: server } = await fresh.t.db
          .insertInto("mail_servers")
          .values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
          .returning("id")
          .executeTakeFirstOrThrow();
        await fresh.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: FIXTURE_DOMAIN, mail_server_id: server }).execute();
        const res = await fetch(`${fresh.url}/api/v1/auth/sign-in`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: freshAddress("novault"), password: mailEnv.password }) });
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ error: { code: "unavailable" } });
        expect(await fresh.t.db.selectFrom("users").select("id").execute()).toEqual([]);
      } finally {
        await fresh.close();
      }
    } finally {
      process.env.DT_VAULT_KEYS_FILE = saved;
    }
  });
});
