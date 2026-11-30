import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, readCredential, Vault } from "@dt-mail/vault";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IMAP_LOGIN, imapLogin, type ImapLogin } from "../auth/imap-login.js";
import { MX_LOOKUP } from "../auth/sign-in.service.js";
import { SMTP_LOGIN, smtpLogin, type SmtpLogin } from "../auth/smtp-login.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { SERVER_GUARD } from "./mailboxes.service.js";

// TASK-036 (ADR-052) against the local Dovecot: POST /mailboxes/:id/primary with the real sign-in, session and CSRF.
// After a switch both the new and the old primary address sign in to the same account; another account's sign-in
// address cannot be taken; another account's further mailbox with the same address is never touched.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));

// Dovecot delays every failed login (about 2 s): wrong passwords are answered by fakes, right ones reach the server.
const logins = { imap: 0 };
const fakeImap: ImapLogin = async (endpoint, user, password) => {
  logins.imap += 1;
  if (password === "imap-down") return "unavailable";
  if (endpoint.servername) return password === "manual-ok" ? "ok" : "invalid_credentials";
  if (password === mailEnv.password) return imapLogin(endpoint, user, password);
  return "invalid_credentials";
};
const fakeSmtp: SmtpLogin = async (endpoint, user, password) => {
  if (endpoint.servername) return password === "manual-ok" ? "ok" : "invalid_credentials";
  if (password === mailEnv.password) return smtpLogin(endpoint, user, password);
  return "invalid_credentials";
};
const guard = { lookup: async () => ["8.8.8.8"], allowed: () => true };

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp([], { realAuth: true, overrides: [[IMAP_LOGIN, fakeImap], [SMTP_LOGIN, fakeSmtp], [MX_LOOKUP, async () => []], [SERVER_GUARD, guard]] });
  const { id } = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: "local dovecot", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind: "domain", value: FIXTURE_DOMAIN, mail_server_id: id }).execute();
});
afterAll(async () => {
  await t?.close();
});

let ipN = 0;
const freshIp = () => `10.7.${Math.floor(++ipN / 250)}.${ipN % 250}`;
const fresh = (p: string) => `${p}-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;

interface Res {
  status: number;
  body: Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };
}
function raw(method: string, path: string, headers: Record<string, string>, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(`${t.url}${path}`, { method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, body: text ? (JSON.parse(text) as Res["body"]) : {} }));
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
async function signInRaw(email: string, password = mailEnv.password) {
  const ip = freshIp();
  const res = await new Promise<{ status: number; cookie: string; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request(`${t.url}/api/v1/auth/sign-in`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip } }, (r) => {
      let text = "";
      r.on("data", (c) => (text += c));
      r.on("end", () => resolve({ status: r.statusCode!, cookie: String(r.headers["set-cookie"] ?? ""), body: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ email, password }));
  });
  return { ...res, ip };
}
async function signIn(email = fresh("primary")): Promise<Session> {
  const r = await signInRaw(email);
  expect(r.status).toBe(200);
  return { token: /__Host-dt_session=([^;]*)/.exec(r.cookie)![1]!, csrf: String(r.body.csrfToken), userId: String(r.body.userId), mailboxId: String(r.body.mailboxId), ip: r.ip };
}
const call = (s: Session, method: string, path: string, body?: unknown) =>
  raw(method, `/api/v1/${path}`, { Cookie: `__Host-dt_session=${s.token}`, "X-CSRF-Token": s.csrf, "X-Forwarded-For": s.ip, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body === undefined ? undefined : JSON.stringify(body));
const issue = (r: Res) => r.body.error?.details?.[0];
const add = async (s: Session, email: string, body: Record<string, unknown> = {}) => {
  const r = await call(s, "POST", "mailboxes", { email, password: mailEnv.password, ...body });
  expect(r.status).toBe(201);
  return String(r.body.id);
};
const switchTo = (s: Session, id: string, password = mailEnv.password) => call(s, "POST", `mailboxes/${id}/primary`, { password });
const markers = (userId: string) =>
  t.t.db.selectFrom("mailboxes").select(["id", "is_primary", "sign_in"]).where("user_id", "=", userId).orderBy("created_at").execute();
const primaryOf = async (userId: string) => (await t.t.db.selectFrom("users").select("primary_mailbox_id").where("id", "=", userId).executeTakeFirstOrThrow()).primary_mailbox_id;
const me = async (s: Session) => (await call(s, "GET", "me")).body as { user: { email: string }; mailboxes: { id: string; primary: boolean }[] };

/** An account (signed in with `old`) with a further mailbox `next` on the same known server. */
async function account() {
  const old = fresh("old");
  const s = await signIn(old);
  const next = fresh("next");
  const nextId = await add(s, next);
  return { s, old, next, nextId };
}

describe("POST /api/v1/mailboxes/:id/primary", () => {
  it("switches the primary; the new and the old address both sign in to the same account; sessions stay", async () => {
    const { s, old, next, nextId } = await account();
    const r = await switchTo(s, nextId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: nextId, address: next, isPrimary: true, signIn: true, manual: false });
    expect(await markers(s.userId)).toEqual([
      { id: s.mailboxId, is_primary: false, sign_in: true },
      { id: nextId, is_primary: true, sign_in: true },
    ]);
    expect(await primaryOf(s.userId)).toBe(nextId);
    // The session that switched still works; /me and /mailboxes follow the new primary.
    const after = await me(s);
    expect(after.user.email).toBe(next);
    expect(after.mailboxes.find((m) => m.primary)?.id).toBe(nextId);
    const list = (await call(s, "GET", "mailboxes")).body.items as { id: string; isPrimary: boolean; signIn: boolean }[];
    expect(list.map((m) => [m.id, m.isPrimary, m.signIn])).toEqual([[s.mailboxId, false, true], [nextId, true, true]]);

    // Sign-in with the new address and with the old one: the same account, never a new one.
    const viaNew = await signInRaw(next);
    expect(viaNew.status).toBe(200);
    expect(viaNew.body).toMatchObject({ userId: s.userId, mailboxId: nextId, created: false });
    const viaOld = await signInRaw(old);
    expect(viaOld.status).toBe(200);
    expect(viaOld.body).toMatchObject({ userId: s.userId, mailboxId: s.mailboxId, created: false });
    expect(await t.t.db.selectFrom("users").select("id").where("id", "=", s.userId).execute()).toHaveLength(1);

    // Audit and change records for both mailboxes; the credential holds the confirmed password.
    expect(await t.t.db.selectFrom("audit_log").select("action").where("target", "=", `mailbox:${nextId}`).where("action", "=", "user.primary_mailbox_changed").execute()).toHaveLength(1);
    for (const id of [nextId, s.mailboxId]) expect(await t.t.db.selectFrom("changes").select("op").where("entity_id", "=", id).where("entity", "=", "mailbox").execute()).toContainEqual({ op: "upsert" });
    const row = await t.t.db.selectFrom("mailboxes").select("credential_id").where("id", "=", nextId).executeTakeFirstOrThrow();
    expect(await readCredential(t.t.db, vault, { id: row.credential_id!, tenantId: DEFAULT_TENANT_ID, userId: s.userId })).toBe(mailEnv.password);

    // Switching back to the old primary (still a sign-in identity of this account) works too.
    expect((await switchTo(s, s.mailboxId)).status).toBe(200);
    expect(await primaryOf(s.userId)).toBe(s.mailboxId);
    expect((await me(s)).user.email).toBe(old);
  });

  it("a wrong password refuses the switch and changes nothing; it counts as a sign-in attempt", async () => {
    const { s, nextId } = await account();
    const before = await markers(s.userId);
    const r = await switchTo(s, nextId, "wrong-password");
    expect(r.status).toBe(400);
    expect(issue(r)).toEqual({ field: "password", issue: "invalid_credentials" });
    expect(await markers(s.userId)).toEqual(before);
    expect(await primaryOf(s.userId)).toBe(s.mailboxId);
    // An empty password is a validation error, never a login.
    const n = logins.imap;
    expect((await switchTo(s, nextId, "")).status).toBe(400);
    expect(logins.imap).toBe(n);
  });

  it("already primary, manual, removed or foreign: refused before any login", async () => {
    const { s } = await account();
    const manualId = await add(s, `m-${randomBytes(3).toString("hex")}@manual.example`, {
      password: "manual-ok",
      manual: { imap: { host: "imap.manual.example", port: 993, tls: "tls" }, smtp: { host: "smtp.manual.example", port: 465, tls: "tls" } },
    });
    const other = await signIn();
    const n = logins.imap;
    const primary = await switchTo(s, s.mailboxId);
    expect([primary.status, issue(primary)]).toEqual([409, { field: "id", issue: "already_primary" }]);
    const manual = await switchTo(s, manualId, "manual-ok");
    expect([manual.status, issue(manual)]).toEqual([409, { field: "id", issue: "not_sign_in_server" }]);
    expect((await switchTo(other, s.mailboxId)).status).toBe(404);
    expect(logins.imap).toBe(n);
    expect(await primaryOf(s.userId)).toBe(s.mailboxId);
  });

  it("another account's sign-in address cannot be taken; both accounts stay as they were", async () => {
    const owner = await signIn(fresh("owner"));
    const ownerAddress = (await me(owner)).user.email;
    const b = await signIn();
    const attached = await add(b, ownerAddress);
    const r = await switchTo(b, attached);
    expect(r.status).toBe(409);
    expect(issue(r)).toEqual({ field: "id", issue: "sign_in_taken" });
    expect(await primaryOf(b.userId)).toBe(b.mailboxId);
    expect(await markers(b.userId)).toEqual([
      { id: b.mailboxId, is_primary: true, sign_in: true },
      { id: attached, is_primary: false, sign_in: false },
    ]);
    expect(await markers(owner.userId)).toEqual([{ id: owner.mailboxId, is_primary: true, sign_in: true }]);
    // The owner still signs in to the owner's account.
    expect((await signInRaw(ownerAddress)).body).toMatchObject({ userId: owner.userId, created: false });

    // An old primary (non-primary sign-in identity) of another account cannot be taken either.
    const c = await account();
    expect((await switchTo(c.s, c.nextId)).status).toBe(200);
    const d = await signIn();
    const attachedOld = await add(d, c.old);
    const taken = await switchTo(d, attachedOld);
    expect([taken.status, issue(taken)]).toEqual([409, { field: "id", issue: "sign_in_taken" }]);
    expect((await signInRaw(c.old)).body).toMatchObject({ userId: c.s.userId });
  });

  it("another account's further mailbox with the same address is unaffected by the switch", async () => {
    const { s, next, nextId } = await account();
    const other = await signIn();
    const theirs = await add(other, next);
    const before = await t.t.db.selectFrom("mailboxes").selectAll().where("id", "=", theirs).executeTakeFirstOrThrow();
    expect((await switchTo(s, nextId)).status).toBe(200);
    expect(await t.t.db.selectFrom("mailboxes").selectAll().where("id", "=", theirs).executeTakeFirstOrThrow()).toEqual(before);
    // Their account still works and lists it as a further mailbox; sign-in with the address enters ours.
    expect(((await call(other, "GET", "mailboxes")).body.items as { id: string; isPrimary: boolean; signIn: boolean }[]).find((m) => m.id === theirs)).toMatchObject({ isPrimary: false, signIn: false });
    expect((await signInRaw(next)).body).toMatchObject({ userId: s.userId, mailboxId: nextId });
  });

  it("removal: the primary is refused; an old primary can be removed and its address then no longer enters this account", async () => {
    const { s, old, nextId } = await account();
    expect((await switchTo(s, nextId)).status).toBe(200);
    const refused = await call(s, "DELETE", `mailboxes/${nextId}`);
    expect([refused.status, issue(refused)]).toEqual([409, { field: "id", issue: "primary_mailbox" }]);
    expect((await call(s, "DELETE", `mailboxes/${s.mailboxId}`)).status).toBe(204);
    expect(await t.t.db.selectFrom("mailboxes").select(["status", "sign_in"]).where("id", "=", s.mailboxId).executeTakeFirstOrThrow()).toEqual({ status: "removing", sign_in: false });
    // The address is free: its next sign-in creates a new account (ADR-037), never this one.
    const again = await signInRaw(old);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: true });
    expect(again.body.userId).not.toBe(s.userId);
  });

  it("a paused further mailbox resumes when it becomes the primary (the confirmed password is stored)", async () => {
    const { s, nextId } = await account();
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: new Date() }).where("id", "=", nextId).execute();
    expect((await switchTo(s, nextId)).status).toBe(200);
    expect(await t.t.db.selectFrom("mailboxes").select(["status", "paused_at"]).where("id", "=", nextId).executeTakeFirstOrThrow()).toEqual({ status: "active", paused_at: null });
  });

  it("two switches of one account at once: one primary in the end, markers in step, every address still signs in", async () => {
    const { s, nextId } = await account();
    const thirdId = await add(s, fresh("third"));
    const [a, b] = await Promise.all([switchTo(s, nextId), switchTo(s, thirdId)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const rows = await markers(s.userId);
    const primaries = rows.filter((r) => r.is_primary);
    expect(primaries).toHaveLength(1);
    expect(await primaryOf(s.userId)).toBe(primaries[0]!.id);
    expect(rows.every((r) => r.sign_in)).toBe(true);
  });

  it("two accounts switching to the same address at once: one wins, the other gets sign_in_taken", async () => {
    const address = fresh("contested");
    const a = await signIn();
    const b = await signIn();
    const ia = await add(a, address);
    const ib = await add(b, address);
    const results = await Promise.all([switchTo(a, ia), switchTo(b, ib)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.map((r) => issue(r)).filter(Boolean)).toEqual([{ field: "id", issue: "sign_in_taken" }]);
    const signIns = await t.t.db.selectFrom("mailboxes").select("user_id").where("address", "=", address).where("sign_in", "=", true).execute();
    expect(signIns).toHaveLength(1);
    const winner = results[0]!.status === 200 ? a : b;
    expect((await signInRaw(address)).body).toMatchObject({ userId: winner.userId, created: false });
  });
});
