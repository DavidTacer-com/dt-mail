import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { isPublicAddress, type Endpoint } from "@dt-mail/mail-servers";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, readCredential, Vault } from "@dt-mail/vault";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IMAP_LOGIN, imapLogin, type ImapLogin } from "../auth/imap-login.js";
import { MX_LOOKUP } from "../auth/sign-in.service.js";
import { SMTP_LOGIN, smtpLogin, type SmtpLogin } from "../auth/smtp-login.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { SERVER_GUARD, type ServerGuard } from "./mailboxes.service.js";

// TASK-007b against the local Dovecot: two domains on it (FIXTURE_DOMAIN by its domain list, SECOND_DOMAIN by MX),
// the real sign-in and session (CSRF included), real IMAP login and SMTP AUTH for the right password.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));

const SECOND_DOMAIN = "nodrafts.dt-mail.test";
const SECOND_MX = "mx.second-local.test";
/** Manual servers: fake public DNS; their logins never reach a network (fakes below record the endpoints). */
const MANUAL_DNS: Record<string, string[]> = {
  "imap.manual.example": ["8.8.8.8"],
  "smtp.manual.example": ["2001:4860:4860::8888"],
  "loopback.manual.example": ["127.0.0.1"],
  "private.manual.example": ["10.1.2.3"],
  "metadata.manual.example": ["169.254.169.254"],
  "mapped.manual.example": ["::ffff:127.0.0.1"],
  "mixed.manual.example": ["8.8.4.4", "192.168.1.10"],
  "multicast.manual.example": ["224.0.0.1"],
};

// Dovecot delays every failed login (about 2 s): wrong passwords are answered by fakes, right ones reach the server.
const seen: { imap: Endpoint[]; smtp: Endpoint[] } = { imap: [], smtp: [] };
const fakeImap: ImapLogin = async (endpoint, user, password) => {
  seen.imap.push(endpoint);
  if (password === "imap-down") return "unavailable";
  if (password === "smtp-down") return "ok";
  if (endpoint.servername) return password === "manual-ok" || password === "smtp-wrong" ? "ok" : "invalid_credentials";
  if (password === mailEnv.password) return imapLogin(endpoint, user, password);
  return "invalid_credentials";
};
const fakeSmtp: SmtpLogin = async (endpoint, user, password) => {
  seen.smtp.push(endpoint);
  if (password === "smtp-wrong") return "invalid_credentials";
  if (password === "smtp-down") return "unavailable";
  if (endpoint.servername) return password === "manual-ok" ? "ok" : "invalid_credentials";
  if (password === mailEnv.password) return smtpLogin(endpoint, user, password);
  return "invalid_credentials";
};
const mx = async (domain: string) => {
  if (domain === "dnsfail.example") throw Object.assign(new Error("dns"), { code: "ESERVFAIL" });
  if (domain === SECOND_DOMAIN) return [{ exchange: SECOND_MX, priority: 10 }];
  return [];
};
const guard: ServerGuard = {
  lookup: async (host) => {
    const r = MANUAL_DNS[host];
    if (!r) throw Object.assign(new Error("dns"), { code: "ENOTFOUND" });
    return r;
  },
  allowed: isPublicAddress,
};

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp([], { realAuth: true, overrides: [[IMAP_LOGIN, fakeImap], [SMTP_LOGIN, fakeSmtp], [MX_LOOKUP, mx], [SERVER_GUARD, guard]] });
  const local = { imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none" as const, smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" as const };
  const a = await t.t.db.insertInto("mail_servers").values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot", ...local }).returning("id").executeTakeFirstOrThrow();
  await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: FIXTURE_DOMAIN, mail_server_id: a.id }).execute();
  const b = await t.t.db.insertInto("mail_servers").values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot by mx", ...local }).returning("id").executeTakeFirstOrThrow();
  await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "mx", value: SECOND_MX, mail_server_id: b.id }).execute();
});
afterAll(async () => {
  await t?.close();
});

let ipN = 0;
const freshIp = () => `10.8.${Math.floor(++ipN / 250)}.${ipN % 250}`;
const fresh = (p = "u", domain = FIXTURE_DOMAIN) => `${p}-${randomBytes(4).toString("hex")}@${domain}`;

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown> & { error?: { code: string; message: string; details?: { field: string; issue: string }[] } };
}
function raw(method: string, path: string, headers: Record<string, string>, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(`${t.url}${path}`, { method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: text ? (JSON.parse(text) as Res["body"]) : {} }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

interface Session {
  token: string;
  csrf: string;
  userId: string;
  mailboxId: string;
  ip: string;
}
async function signIn(email = fresh("primary")): Promise<Session> {
  const ip = freshIp();
  const r = await raw("POST", "/api/v1/auth/sign-in", { "Content-Type": "application/json", "X-Forwarded-For": ip }, JSON.stringify({ email, password: mailEnv.password }));
  expect(r.status).toBe(200);
  const cookie = String(r.headers["set-cookie"]);
  return { token: /__Host-dt_session=([^;]*)/.exec(cookie)![1]!, csrf: String(r.body.csrfToken), userId: String(r.body.userId), mailboxId: String(r.body.mailboxId), ip };
}
const call = (s: Session, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
  raw(method, `/api/v1/${path}`, { Cookie: `__Host-dt_session=${s.token}`, "X-CSRF-Token": s.csrf, "X-Forwarded-For": s.ip, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...extra }, body === undefined ? undefined : JSON.stringify(body));
const add = (s: Session, body: Record<string, unknown>, extra?: Record<string, string>) => call(s, "POST", "mailboxes", body, extra);
const issue = (r: Res) => r.body.error?.details?.[0];

const manual = (over: Record<string, unknown> = {}) => ({
  imap: { host: "imap.manual.example", port: 993, tls: "tls" },
  smtp: { host: "smtp.manual.example", port: 587, tls: "starttls" },
  ...over,
});
const attempts = () => t.t.db.selectFrom("auth_attempts").select(({ fn }) => fn.countAll<string>().as("n")).executeTakeFirstOrThrow().then((r) => Number(r.n));

describe("POST /api/v1/mailboxes", () => {
  it("adds a mailbox on a known domain after a real IMAP login and SMTP AUTH; sealed credential, audit, change record", async () => {
    const s = await signIn();
    const email = fresh("second");
    const r = await add(s, { email, password: mailEnv.password, displayName: "  Work  " });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ id: expect.any(String), address: email, displayName: "Work", syncState: "syncing", lastSyncedAt: null, isPrimary: false, signIn: false, manual: false, cachePurged: false });
    const row = await t.t.db.selectFrom("mailboxes").selectAll().where("id", "=", String(r.body.id)).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ user_id: s.userId, username: email, manual: false, status: "active" });
    expect(await readCredential(t.t.db, vault, { id: row.credential_id!, tenantId: DEFAULT_TENANT_ID, userId: s.userId })).toBe(mailEnv.password);
    const cred = await t.t.db.selectFrom("credentials").select("ciphertext").where("id", "=", row.credential_id).executeTakeFirstOrThrow();
    expect(cred.ciphertext.includes(Buffer.from(mailEnv.password))).toBe(false);
    expect(await t.t.db.selectFrom("audit_log").select("action").where("target", "=", `mailbox:${row.id}`).execute()).toEqual([{ action: "mailbox.created" }]);
    expect(await t.t.db.selectFrom("changes").select(["entity", "op"]).where("entity_id", "=", row.id).execute()).toEqual([{ entity: "mailbox", op: "upsert" }]);
    // Real logins went to the local server, by name, without a pinned address.
    expect(seen.smtp.at(-1)).toEqual({ host: mailEnv.host, port: mailEnv.submissionPort, tls: "none" });

    // At once in /mailboxes (primary first) and /identities (not the default).
    const list = await call(s, "GET", "mailboxes");
    expect((list.body.items as { id: string; isPrimary: boolean }[]).map((m) => [m.id, m.isPrimary])).toEqual([[s.mailboxId, true], [row.id, false]]);
    const ids = await call(s, "GET", "identities");
    expect(ids.body.items).toEqual([expect.objectContaining({ mailboxId: s.mailboxId, isDefault: true }), { mailboxId: row.id, address: email, displayName: "Work", signatureHtml: null, signatureMode: "simple", signatureOnNew: true, signatureOnReply: true, isDefault: false }]);
    // A draft (reply) can be written from it.
    const draft = await call(s, "POST", "drafts", { mailboxId: row.id, to: [], cc: [], bcc: [], subject: "x", html: "<p>x</p>", text: "x", attachmentIds: [] });
    expect(draft.status).toBe(201);
    expect(draft.body.mailboxId).toBe(row.id);
  });

  it("finds the second domain's server by MX", async () => {
    const s = await signIn();
    const email = fresh("mx", SECOND_DOMAIN);
    const r = await add(s, { email, password: mailEnv.password });
    expect(r.status).toBe(201);
    const row = await t.t.db.selectFrom("mailboxes as m").innerJoin("mail_servers as s", "s.id", "m.mail_server_id").select(["s.name", "m.address"]).where("m.id", "=", String(r.body.id)).executeTakeFirstOrThrow();
    expect(row).toEqual({ name: "local dovecot by mx", address: email });
  });

  it("the same address twice (any case) → 409; signing in with a further mailbox's address opens its own account", async () => {
    const s = await signIn();
    const email = fresh("dup");
    expect((await add(s, { email, password: mailEnv.password })).status).toBe(201);
    const again = await add(s, { email: email.toUpperCase().replace(FIXTURE_DOMAIN.toUpperCase(), FIXTURE_DOMAIN), password: "whatever" });
    expect(again.status).toBe(409);
    expect(issue(again)).toEqual({ field: "email", issue: "already_added" });
    // The primary address too.
    const primary = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", s.mailboxId).executeTakeFirstOrThrow()).address;
    expect((await add(s, { email: primary, password: "x" })).status).toBe(409);
    const signIn2 = await raw("POST", "/api/v1/auth/sign-in", { "Content-Type": "application/json", "X-Forwarded-For": freshIp() }, JSON.stringify({ email, password: mailEnv.password }));
    expect(signIn2.status).toBe(200);
    expect(signIn2.body).toMatchObject({ created: true });
    expect(signIn2.body.userId).not.toBe(s.userId);
  });

  it("ADR-037: an address can be one account's primary and other accounts' further mailbox; data stays separate", async () => {
    const owner = await signIn();
    const ownerRow = await t.t.db.selectFrom("mailboxes").selectAll().where("id", "=", owner.mailboxId).executeTakeFirstOrThrow();
    const before = await t.t.db.selectFrom("credentials").selectAll().where("id", "=", ownerRow.credential_id).executeTakeFirstOrThrow();
    const b = await signIn();
    const c = await signIn();
    // A wrong password is still the generic error (nothing else to tell apart now).
    const wrong = await add(b, { email: ownerRow.address, password: "wrong" });
    expect(wrong.status).toBe(400);
    expect(issue(wrong)).toEqual({ field: "password", issue: "invalid_credentials" });
    const rb = await add(b, { email: ownerRow.address, password: mailEnv.password });
    const rc = await add(c, { email: ownerRow.address, password: mailEnv.password });
    expect([rb.status, rc.status]).toEqual([201, 201]);
    const ids = [String(rb.body.id), String(rc.body.id)];
    expect(new Set([owner.mailboxId, ...ids]).size).toBe(3);
    // The owner's row and credential are untouched; each attachment has its own sealed credential.
    expect(await t.t.db.selectFrom("credentials").selectAll().where("id", "=", ownerRow.credential_id).executeTakeFirstOrThrow()).toEqual(before);
    const rows = await t.t.db.selectFrom("mailboxes").select(["id", "user_id", "credential_id", "is_primary"]).where("id", "in", ids).orderBy("created_at").execute();
    expect(rows.map((r) => [r.user_id, r.is_primary])).toEqual([[b.userId, false], [c.userId, false]]);
    expect(new Set([ownerRow.credential_id, ...rows.map((r) => r.credential_id)]).size).toBe(3);

    // Separate data: a folder of B's row is visible to B only; the owner sees only the owner's.
    const folderOf = async (mailboxId: string) =>
      (await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: null, special_use_source: null }).returning("id").executeTakeFirstOrThrow()).id;
    const fb = await folderOf(ids[0]!);
    const fo = await folderOf(owner.mailboxId);
    const folders = async (s: Session) => ((await call(s, "GET", "folders")).body.items as { id: string }[]).map((f) => f.id);
    expect(await folders(b)).toEqual([fb]);
    expect(await folders(owner)).toEqual([fo]);
    expect(await folders(c)).toEqual([]);
    expect((await call(owner, "GET", `folders?mailboxId=${ids[0]}`)).status).toBe(404);
    expect((await call(b, "PATCH", `mailboxes/${owner.mailboxId}`, { displayName: "x" })).status).toBe(404);
    expect((await call(c, "PATCH", `mailboxes/${ids[0]}`, { password: mailEnv.password })).status).toBe(404);

    // The owner still signs in to the owner's account; B's attachment stays.
    const again = await raw("POST", "/api/v1/auth/sign-in", { "Content-Type": "application/json", "X-Forwarded-For": freshIp() }, JSON.stringify({ email: ownerRow.address, password: mailEnv.password }));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ userId: owner.userId, mailboxId: owner.mailboxId, created: false });
    expect(await t.t.db.selectFrom("mailboxes").select("id").where("id", "in", ids).execute()).toHaveLength(2);
  });

  it("ADR-037: the owner can sign in although the address was attached elsewhere first", async () => {
    const b = await signIn();
    const email = fresh("first-elsewhere");
    expect((await add(b, { email, password: mailEnv.password })).status).toBe(201);
    const owner = await raw("POST", "/api/v1/auth/sign-in", { "Content-Type": "application/json", "X-Forwarded-For": freshIp() }, JSON.stringify({ email, password: mailEnv.password }));
    expect(owner.status).toBe(200);
    expect(owner.body).toMatchObject({ created: true });
    const row = await t.t.db.selectFrom("mailboxes").select(["user_id", "is_primary"]).where("id", "=", String(owner.body.mailboxId)).executeTakeFirstOrThrow();
    expect(row).toEqual({ user_id: owner.body.userId, is_primary: true });
    expect(await t.t.db.selectFrom("mailboxes").select("id").where("user_id", "=", b.userId).execute()).toHaveLength(2);
  });

  it("a refused SMTP AUTH or a refused IMAP login is the same generic error; nothing is stored", async () => {
    const s = await signIn();
    for (const [email, password] of [[fresh("smtp"), "smtp-wrong"], [fresh("imap"), "nope"]] as const) {
      const r = await add({ ...s, ip: freshIp() }, { email, password });
      expect(r.status).toBe(400);
      expect(issue(r)).toEqual({ field: "password", issue: "invalid_credentials" });
    }
    expect(await t.t.db.selectFrom("mailboxes").select("id").where("user_id", "=", s.userId).execute()).toHaveLength(1);
  });

  it("limits failures per address (3, shared with sign-in) and per user (10); Retry-After; a success clears the address", async () => {
    const s = await signIn();
    const email = fresh("limit");
    for (let i = 0; i < 3; i++) expect((await add({ ...s, ip: freshIp() }, { email, password: `bad${i}` })).status).toBe(400);
    const limited = await add({ ...s, ip: freshIp() }, { email, password: mailEnv.password });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // Sign-in of the same address shares the address limit.
    const si = await raw("POST", "/api/v1/auth/sign-in", { "Content-Type": "application/json", "X-Forwarded-For": freshIp() }, JSON.stringify({ email, password: mailEnv.password }));
    expect(si.status).toBe(429);

    const u = await signIn();
    for (let i = 0; i < 10; i++) expect((await add({ ...u, ip: freshIp() }, { email: fresh("many"), password: "bad" })).status).toBe(400);
    const userLimited = await add({ ...u, ip: freshIp() }, { email: fresh("eleventh"), password: mailEnv.password });
    expect(userLimited.status).toBe(429);
  });

  it("no profile → 400 server/unknown_server and the attempt is given back; DNS failure → 503", async () => {
    const s = await signIn();
    const before = await attempts();
    const r = await add(s, { email: fresh("x", "unknown-domain.example"), password: "p" });
    expect(r.status).toBe(400);
    expect(issue(r)).toEqual({ field: "server", issue: "unknown_server" });
    const dns = await add(s, { email: fresh("x", "dnsfail.example"), password: "p" });
    expect(dns.status).toBe(503);
    expect(issue(dns)).toEqual({ field: "server", issue: "dns" });
    const down = await add(s, { email: fresh("down"), password: "imap-down" });
    expect(down.status).toBe(503);
    expect(issue(down)).toEqual({ field: "imap", issue: "unreachable" });
    expect(await attempts()).toBe(before);
    expect((await add(s, { email: "not-an-address", password: "p" })).status).toBe(400);
  });

  it("manual settings: refused for a hosted domain; connected by the checked address with the name as servername", async () => {
    const s = await signIn();
    const hosted = await add(s, { email: fresh("hosted"), password: "manual-ok", manual: manual() });
    expect(hosted.status).toBe(400);
    expect(issue(hosted)).toEqual({ field: "manual", issue: "known_server" });

    const email = `Ana-${randomBytes(3).toString("hex")}@own-server.example`;
    seen.imap.length = 0;
    seen.smtp.length = 0;
    const r = await add(s, { email, password: "manual-ok", manual: manual({ username: "ana.login" }) });
    expect(r.status).toBe(201);
    expect(seen.imap).toEqual([{ host: "8.8.8.8", port: 993, tls: "implicit", servername: "imap.manual.example" }]);
    expect(seen.smtp).toEqual([{ host: "2001:4860:4860::8888", port: 587, tls: "starttls", servername: "smtp.manual.example" }]);
    const row = await t.t.db
      .selectFrom("mailboxes as m")
      .innerJoin("mail_servers as ms", "ms.id", "m.mail_server_id")
      .select(["m.username", "m.manual", "ms.kind", "ms.imap_host", "ms.imap_port", "ms.imap_tls", "ms.smtp_host", "ms.smtp_port", "ms.smtp_tls"])
      .where("m.id", "=", String(r.body.id))
      .executeTakeFirstOrThrow();
    // The names are stored, never the addresses: every later connection checks DNS again (worker, pinProfile).
    expect(row).toEqual({ username: "ana.login", manual: true, kind: "manual", imap_host: "imap.manual.example", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.manual.example", smtp_port: 587, smtp_tls: "starttls" });
    expect(await t.t.db.selectFrom("mail_server_matches").select("value").where("mail_server_id", "=", String(r.body.id)).execute()).toEqual([]);

    // Another account may attach the same address on its own server: unique per user, so nobody can squat it.
    const other = await signIn();
    expect((await add(other, { email, password: "manual-ok", manual: manual() })).status).toBe(201);
  });

  it.each([
    ["loopback.manual.example", "not_allowed"],
    ["private.manual.example", "not_allowed"],
    ["metadata.manual.example", "not_allowed"],
    ["mapped.manual.example", "not_allowed"],
    ["mixed.manual.example", "not_allowed"],
    ["multicast.manual.example", "not_allowed"],
    ["127.0.0.1", "invalid"],
    ["[::1]", "invalid"],
    ["nxdomain.manual.example", "unresolvable"],
    ["local host", "invalid"],
  ])("SSRF guard: IMAP host %s → %s, nothing is connected", async (host, expected) => {
    const s = await signIn();
    seen.imap.length = 0;
    const r = await add(s, { email: fresh("ssrf", "own-server.example"), password: "manual-ok", manual: manual({ imap: { host, port: 993, tls: "tls" } }) });
    expect(r.status).toBe(400);
    expect(issue(r)).toEqual({ field: "manual.imap.host", issue: expected });
    expect(seen.imap).toEqual([]);
  });

  it("SSRF guard: SMTP host and ports outside 993/143 and 465/587/25, plain text refused", async () => {
    const s = await signIn();
    const smtp = await add(s, { email: fresh("p", "own-server.example"), password: "manual-ok", manual: manual({ smtp: { host: "private.manual.example", port: 465, tls: "tls" } }) });
    expect(issue(smtp)).toEqual({ field: "manual.smtp.host", issue: "not_allowed" });
    for (const [m, field] of [
      [manual({ imap: { host: "imap.manual.example", port: 22, tls: "tls" } }), "manual.imap.port"],
      [manual({ smtp: { host: "smtp.manual.example", port: 2525, tls: "tls" } }), "manual.smtp.port"],
      [manual({ imap: { host: "imap.manual.example", port: 143, tls: "none" } }), "manual.imap.tls"],
    ] as const) {
      const r = await add(s, { email: fresh("p", "own-server.example"), password: "manual-ok", manual: m });
      expect(r.status).toBe(400);
      expect(r.body.error?.details?.map((d) => d.field)).toContain(field);
    }
  });

  it("CSRF token and JSON required; Idempotency-Key replays the stored response", async () => {
    const s = await signIn();
    const noCsrf = await raw("POST", "/api/v1/mailboxes", { Cookie: `__Host-dt_session=${s.token}`, "Content-Type": "application/json", "X-Forwarded-For": s.ip }, JSON.stringify({ email: fresh(), password: mailEnv.password }));
    expect(noCsrf.status).toBe(403);
    const unauth = await raw("POST", "/api/v1/mailboxes", { "Content-Type": "application/json" }, JSON.stringify({ email: fresh(), password: mailEnv.password }));
    expect(unauth.status).toBe(401);
    const key = { "Idempotency-Key": `add-${randomBytes(4).toString("hex")}` };
    const body = { email: fresh("idem"), password: mailEnv.password };
    const first = await add(s, body, key);
    const second = await add(s, body, key);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(await t.t.db.selectFrom("mailboxes").select("id").where("user_id", "=", s.userId).execute()).toHaveLength(2);
  });
});

describe("review fixes", () => {
  it("manual settings cannot reach a hosted mailbox: hosted login name or a preconfigured server's host", async () => {
    await t.t.db.insertInto("mail_servers").values({ tenant_id: DEFAULT_TENANT_ID, name: "hosted elsewhere", imap_host: "imap.hosted.example", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.hosted.example", smtp_port: 465, smtp_tls: "implicit" }).execute();
    MANUAL_DNS["imap.hosted.example"] = ["8.8.8.8"];
    const s = await signIn();
    const byName = await add(s, { email: fresh("x", "own-server.example"), password: "manual-ok", manual: manual({ username: fresh("victim") }) });
    expect(issue(byName)).toEqual({ field: "manual.username", issue: "known_server" });
    const byHost = await add(s, { email: fresh("x", "own-server.example"), password: "manual-ok", manual: manual({ imap: { host: "imap.hosted.example", port: 993, tls: "tls" } }) });
    expect(issue(byHost)).toEqual({ field: "manual", issue: "known_server" });
  });

  it("manual attempts are limited per login name at the host, whatever address is typed; a manual success clears nothing", async () => {
    const s = await signIn();
    for (let i = 0; i < 3; i++) {
      const r = await add({ ...s, ip: freshIp() }, { email: fresh(`spread${i}`, "own-server.example"), password: "bad", manual: manual({ username: "target.login" }) });
      expect(r.status).toBe(400);
    }
    const limited = await add({ ...s, ip: freshIp() }, { email: fresh("spread3", "own-server.example"), password: "manual-ok", manual: manual({ username: "TARGET.login" }) });
    expect(limited.status).toBe(429);
  });

  it("IMAP accepted but SMTP unreachable: 503 and the attempt still counts", async () => {
    const s = await signIn();
    const before = await attempts();
    const r = await add(s, { email: fresh("smtpdown"), password: "smtp-down" });
    expect(r.status).toBe(503);
    expect(issue(r)).toEqual({ field: "smtp", issue: "unreachable" });
    expect(await attempts()).toBe(before + 3);
  });
});

describe("PATCH /api/v1/mailboxes/:id", () => {
  it("sender name (TASK-037): one line only, trimmed, max 200; any name the user sends stops the seed from Sent", async () => {
    const s = await signIn();
    const added = await add(s, { email: fresh("name"), password: mailEnv.password });
    const id = String(added.body.id);
    const seeded = () => t.t.db.selectFrom("mailboxes").select(["display_name", "display_name_seeded_at"]).where("id", "=", id).executeTakeFirstOrThrow();
    // Added without a name: the worker may seed it once.
    expect(await seeded()).toEqual({ display_name: null, display_name_seeded_at: null });

    for (const bad of ["A\r\nBcc: x@dt-mail.test", "A\nB", "A\rB", "A\tB", "A\u0000B", "A\u007fB", "A\u0085B", "A\u2028B", "A\u2029B"]) {
      const r = await call(s, "PATCH", `mailboxes/${id}`, { displayName: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body).toMatchObject({ error: { code: "validation_failed", details: [{ field: "displayName", issue: "single_line" }] } });
    }
    expect(await seeded()).toEqual({ display_name: null, display_name_seeded_at: null }); // refused: nothing changed
    expect((await call(s, "PATCH", `mailboxes/${id}`, { displayName: "a".repeat(201) })).body).toMatchObject({ error: { details: [{ field: "displayName", issue: "max_length" }] } });

    const ok = await call(s, "PATCH", `mailboxes/${id}`, { displayName: "  Tacer Šimić  " });
    expect(ok.status).toBe(200);
    expect(ok.body.displayName).toBe("Tacer Šimić");
    expect((await call(s, "PATCH", `mailboxes/${id}`, { displayName: "a".repeat(200) })).status).toBe(200);
    expect((await call(s, "PATCH", `mailboxes/${id}`, { displayName: "   " })).body.displayName).toBeNull();
    expect(await seeded()).toEqual({ display_name: null, display_name_seeded_at: expect.any(Date) });

    // At add time too: refused with a control character; a given name marks it as seeded.
    expect((await add(s, { email: fresh("name2"), password: mailEnv.password, displayName: "X\r\nY" })).status).toBe(400);
    const named = await add(s, { email: fresh("name3"), password: mailEnv.password, displayName: "PetPrep" });
    expect((await t.t.db.selectFrom("mailboxes").select("display_name_seeded_at").where("id", "=", String(named.body.id)).executeTakeFirstOrThrow()).display_name_seeded_at).toBeInstanceOf(Date);
  });

  it("renames; a new password is checked, stored and resumes a paused mailbox; wrong one changes nothing", async () => {
    const s = await signIn();
    const added = await add(s, { email: fresh("patch"), password: mailEnv.password });
    const id = String(added.body.id);
    // Paused for long enough that its cache was purged (TASK-023-3).
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: new Date(Date.now() - 8 * 86_400_000), cache_purged_at: new Date() }).where("id", "=", id).execute();
    expect((await call(s, "GET", "mailboxes")).body.items).toContainEqual(expect.objectContaining({ id, syncState: "error", cachePurged: true }));

    const renamed = await call(s, "PATCH", `mailboxes/${id}`, { displayName: "Private" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id, displayName: "Private", syncState: "error" });
    expect((await call(s, "PATCH", `mailboxes/${id}`, { displayName: null })).body.displayName).toBeNull();

    const row = await t.t.db.selectFrom("mailboxes").select(["credential_id"]).where("id", "=", id).executeTakeFirstOrThrow();
    const wrong = await call(s, "PATCH", `mailboxes/${id}`, { password: "wrong" });
    expect(wrong.status).toBe(400);
    expect(issue(wrong)).toEqual({ field: "password", issue: "invalid_credentials" });
    expect((await t.t.db.selectFrom("mailboxes").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status).toBe("auth_failed");

    const ok = await call(s, "PATCH", `mailboxes/${id}`, { password: mailEnv.password });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ syncState: "syncing", cachePurged: false });
    expect(await t.t.db.selectFrom("mailboxes").select(["status", "paused_at", "cache_purged_at"]).where("id", "=", id).executeTakeFirstOrThrow()).toEqual({ status: "active", paused_at: null, cache_purged_at: null });
    expect(await readCredential(t.t.db, vault, { id: row.credential_id!, tenantId: DEFAULT_TENANT_ID, userId: s.userId })).toBe(mailEnv.password);
    expect(await t.t.db.selectFrom("audit_log").select("action").where("target", "=", `mailbox:${id}`).orderBy("at").execute()).toEqual([
      { action: "mailbox.created" },
      { action: "mailbox.updated" },
      { action: "mailbox.updated" },
      { action: "mailbox.password_replaced" },
    ]);
    expect((await call(s, "PATCH", `mailboxes/${id}`, {})).status).toBe(400);
  });

  it("authz: user B can neither change nor see user A's mailboxes, nor write drafts from them", async () => {
    const a = await signIn();
    const added = await add(a, { email: fresh("a2"), password: mailEnv.password });
    const b = await signIn();
    for (const id of [String(added.body.id), a.mailboxId]) {
      expect((await call(b, "PATCH", `mailboxes/${id}`, { displayName: "mine" })).status).toBe(404);
      expect((await call(b, "PATCH", `mailboxes/${id}`, { password: mailEnv.password })).status).toBe(404);
      const draft = await call(b, "POST", "drafts", { mailboxId: id, to: [], cc: [], bcc: [], subject: "x", html: "<p>x</p>", text: "x", attachmentIds: [] });
      expect(draft.status).toBe(400);
    }
    expect(((await call(b, "GET", "mailboxes")).body.items as { id: string }[]).map((m) => m.id)).toEqual([b.mailboxId]);
    expect(((await call(b, "GET", "identities")).body.items as { mailboxId: string }[]).map((m) => m.mailboxId)).toEqual([b.mailboxId]);
    expect((await t.t.db.selectFrom("mailboxes").select("display_name").where("id", "=", String(added.body.id)).executeTakeFirstOrThrow()).display_name).toBeNull();
  });
});
