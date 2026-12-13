import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_TENANT_ID, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { isPublicAddress } from "../media/ssrf.js";
import { asPrincipal } from "../test-app.test-util.js";
import { ONE_CLICK_BODY, ONE_CLICK_POLICY, oneClickPolicy, type OneClickPolicy } from "./one-click.js";
import { UNSUBSCRIBE_LIMITS } from "./unsubscribe.service.js";

// TASK-061 (ADR-080). Synthetic mail only (DEVELOPMENT-RULES §17); rows as the sync stores them. The "sender" is a local
// http server: the app's one-click policy is replaced by one that allows exactly that server (127.0.0.1, its port, http)
// plus the production rules for everything else; a second app keeps the production policy unchanged.

let sender: Server;
let port: number;
const hits: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];
let status = 200;
let t: IntApp;
let prod: IntApp;

beforeAll(async () => {
  sender = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      hits.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      res.writeHead(status, status === 302 ? { location: "http://127.0.0.1:1/elsewhere", "set-cookie": "s=1" } : { "set-cookie": "s=1" }).end("<p>secret page</p>");
    });
  });
  await new Promise<void>((r) => sender.listen(0, "127.0.0.1", r));
  port = (sender.address() as AddressInfo).port;
  const local: OneClickPolicy = {
    resolve: async (host) => (host === "list.test" ? [{ address: "127.0.0.1", family: 4 }] : host === "internal.test" ? [{ address: "127.0.0.1", family: 4 }, { address: "10.0.0.7", family: 4 }] : oneClickPolicy.resolve(host)),
    isAllowedAddress: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
    ports: new Set([port, 443]),
    protocols: new Set(["http:", "https:"]),
  };
  t = await createIntApp([], { overrides: [[ONE_CLICK_POLICY, local]] });
  prod = await createIntApp();
});
afterAll(async () => {
  await t.close();
  await prod.close();
  await new Promise<void>((r) => sender.close(() => r()));
});
beforeEach(() => {
  hits.length = 0;
  status = 200;
});

type Json = Record<string, unknown>;
async function call(app: IntApp, p: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${app.url}/api/v1/${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json, text };
}

async function user(app: IntApp = t): Promise<{ p: Principal; mailbox: string; inbox: string }> {
  const mailbox = await createTestMailbox(app.t.db, { address: `${randomUUID().slice(0, 8)}@unsub.example` });
  const { user_id } = await app.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  const inbox = await folder(app, mailbox, "INBOX", "inbox");
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox, inbox };
}

async function folder(app: IntApp, mailboxId: string, path: string, role: FolderSpecialUse): Promise<string> {
  const row = await app.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

let uid = 1;
/** A received message in `folderId` with the given List-Unsubscribe columns, in its own thread. */
async function message(app: IntApp, mailboxId: string, folderId: string, u: { url?: string | null; mailto?: string | null; oneClick?: boolean }) {
  const th = await app.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, last_message_at: new Date() }).returning("id").executeTakeFirstOrThrow();
  const m = await app.t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      identity_key: `m:${randomUUID()}`,
      subject: "Weekly news",
      from_addrs: JSON.stringify([{ name: "News", address: "news@list.example" }]),
      to_addrs: JSON.stringify([]),
      cc_addrs: JSON.stringify([]),
      reply_to_addrs: JSON.stringify([]),
      received_at: new Date(),
      size: 10,
      body_state: "fetched",
      thread_id: th.id,
      unsubscribe_url: u.url ?? null,
      unsubscribe_mailto: u.mailto ?? null,
      unsubscribe_one_click: u.oneClick ?? false,
      unsubscribe_checked: true,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await app.t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, folder_id: folderId, uid: uid++, message_id: m.id }).execute();
  return { id: m.id, threadId: th.id };
}

const offer = async (app: IntApp, p: Principal, threadId: string) => ((await call(app, p, "GET", `threads/${threadId}`)).body.messages as Json[])[0]!.unsubscribe;
const stored = (app: IntApp, id: string) => app.t.db.selectFrom("messages").select(["unsubscribed_at", "unsubscribed_via"]).where("id", "=", id).executeTakeFirstOrThrow();

describe("POST /messages/:id/unsubscribe (TASK-061)", () => {
  it("one-click: shows the method (no URL), POSTs the RFC 8058 body once, records it; a repeat sends nothing", async () => {
    const u = await user();
    const m = await message(t, u.mailbox, u.inbox, { url: `http://list.test:${port}/u/abc?t=1`, mailto: "mailto:leave@list.example", oneClick: true });
    expect(await offer(t, u.p, m.threadId)).toEqual({ method: "one_click", url: null, address: null, unsubscribedAt: null, unsubscribedVia: null });

    const r = await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ via: "one_click", unsubscribedAt: expect.any(String) });
    expect(r.text).not.toContain("secret page"); // the sender's answer never reaches the client
    expect(hits.map((h) => [h.method, h.url, h.body])).toEqual([["POST", "/u/abc?t=1", ONE_CLICK_BODY]]);
    for (const h of ["cookie", "authorization", "x-test-principal", "referer"]) expect(hits[0]!.headers[h], h).toBeUndefined();
    expect((await stored(t, m.id)).unsubscribed_via).toBe("one_click");
    expect(await offer(t, u.p, m.threadId)).toMatchObject({ method: "one_click", unsubscribedVia: "one_click", unsubscribedAt: r.body.unsubscribedAt });
    const change = await t.t.db.selectFrom("changes").select(["entity", "op"]).where("user_id", "=", u.p.userId).where("entity_id", "=", m.id).execute();
    expect(change).toEqual([{ entity: "message", op: "upsert" }]);

    const again = await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`);
    expect(again.body).toEqual(r.body);
    expect(hits).toHaveLength(1);
  });

  it("one-click: a redirect is not followed and counts as accepted; an error status records nothing", async () => {
    const u = await user();
    status = 302;
    const moved = await message(t, u.mailbox, u.inbox, { url: `http://list.test:${port}/u/1`, oneClick: true });
    expect((await call(t, u.p, "POST", `messages/${moved.id}/unsubscribe`)).status).toBe(200);
    expect(hits.map((h) => h.url)).toEqual(["/u/1"]);

    status = 500;
    const broken = await message(t, u.mailbox, u.inbox, { url: `http://list.test:${port}/u/2`, oneClick: true });
    const r = await call(t, u.p, "POST", `messages/${broken.id}/unsubscribe`);
    expect([r.status, (r.body.error as Json).code]).toEqual([502, "unsubscribe_failed"]);
    expect(r.text).not.toContain("secret page");
    expect(await stored(t, broken.id)).toEqual({ unsubscribed_at: null, unsubscribed_via: null });
  });

  it("SSRF: internal, loopback, link-local and metadata targets are refused before any connection", async () => {
    const u = await user();
    const internal = await message(t, u.mailbox, u.inbox, { url: `http://internal.test:${port}/u`, oneClick: true });
    const r = await call(t, u.p, "POST", `messages/${internal.id}/unsubscribe`);
    expect([r.status, (r.body.error as Json).code]).toEqual([502, "unsubscribe_failed"]);
    // The host also resolves to an allowed address (the local server), yet one internal answer refuses it as a whole.
    expect(hits).toHaveLength(0);

    // The production policy (second app): every one of these is refused; the local server is never reached either.
    const v = await user(prod);
    for (const url of [
      `http://127.0.0.1:${port}/u`,
      "https://127.0.0.1/u",
      "https://localhost/u",
      "https://10.0.0.1/u",
      "https://192.168.1.1/u",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/u",
      "https://[fd00::1]/u",
      "https://[::ffff:10.0.0.1]/u",
      "https://93.184.216.34:8080/u",
    ]) {
      const m = await message(prod, v.mailbox, v.inbox, { url, oneClick: true });
      const res = await call(prod, v.p, "POST", `messages/${m.id}/unsubscribe`);
      expect([url, res.status, (res.body.error as Json).code]).toEqual([url, 502, "unsubscribe_failed"]);
      expect(await stored(prod, m.id)).toEqual({ unsubscribed_at: null, unsubscribed_via: null });
    }
    expect(hits).toHaveLength(0);
  });

  it("the target comes only from the stored header: a URL in the request body is ignored", async () => {
    const u = await user();
    const m = await message(t, u.mailbox, u.inbox, { url: `http://list.test:${port}/u/stored`, oneClick: true });
    const r = await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`, { url: "http://169.254.169.254/", address: "x@evil.example" });
    expect(r.status).toBe(200);
    expect(hits.map((h) => h.url)).toEqual(["/u/stored"]);
  });

  it("mailto: the unsubscribe mail is scheduled from the receiving mailbox with only the first address, subject and body", async () => {
    const u = await user();
    const m = await message(t, u.mailbox, u.inbox, { url: null, mailto: "mailto:Leave@List.example,other@list.example?subject=Remove&cc=victim@x.example&body=please%20remove" });
    expect(await offer(t, u.p, m.threadId)).toMatchObject({ method: "mailto", address: "leave@list.example", url: null });
    const r = await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`);
    expect(r.body).toMatchObject({ via: "mailto" });
    const out = await t.t.db
      .selectFrom("outbox as o")
      .innerJoin("drafts as d", "d.id", "o.draft_id")
      .select(["o.mailbox_id", "o.state", "o.recipients", "o.send_at", "d.to_addrs", "d.cc_addrs", "d.bcc_addrs", "d.subject", "d.text", "d.html"])
      .where("o.user_id", "=", u.p.userId)
      .execute();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ mailbox_id: u.mailbox, state: "scheduled", recipients: 1, to_addrs: [{ name: null, address: "leave@list.example" }], cc_addrs: [], bcc_addrs: [], subject: "Remove", text: "please remove", html: "" });
    expect(new Date(out[0]!.send_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(hits).toHaveLength(0);
  });

  it("link: nothing is sent, the visit is recorded; the URL is offered to the client", async () => {
    const u = await user();
    const m = await message(t, u.mailbox, u.inbox, { url: "https://list.example/prefs?u=1" });
    expect(await offer(t, u.p, m.threadId)).toMatchObject({ method: "link", url: "https://list.example/prefs?u=1", address: null });
    expect((await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`)).body).toMatchObject({ via: "link" });
    expect(hits).toHaveLength(0);
    expect(await t.t.db.selectFrom("outbox").select("id").where("user_id", "=", u.p.userId).execute()).toEqual([]);
  });

  it("nothing to offer: no header, or the user's own copy in Sent → 409; another user's message → 404 and untouched", async () => {
    const u = await user();
    const none = await message(t, u.mailbox, u.inbox, {});
    expect(await offer(t, u.p, none.threadId)).toBeNull();
    const r = await call(t, u.p, "POST", `messages/${none.id}/unsubscribe`);
    expect([r.status, (r.body.error as Json).details]).toEqual([409, [{ field: "id", issue: "no_unsubscribe" }]]);
    const sent = await folder(t, u.mailbox, "Sent", "sent");
    const own = await message(t, u.mailbox, sent, { url: `http://list.test:${port}/u`, oneClick: true });
    expect(await offer(t, u.p, own.threadId)).toBeNull();
    expect((await call(t, u.p, "POST", `messages/${own.id}/unsubscribe`)).status).toBe(409);

    const other = await user();
    const theirs = await message(t, other.mailbox, other.inbox, { url: `http://list.test:${port}/u`, oneClick: true });
    expect((await call(t, u.p, "POST", `messages/${theirs.id}/unsubscribe`)).status).toBe(404);
    expect(await stored(t, theirs.id)).toEqual({ unsubscribed_at: null, unsubscribed_via: null });
    expect(hits).toHaveLength(0);
  });

  it("rate limit per user: over the hourly cap → 429 before any request; other users are not affected", async () => {
    const u = await user();
    const cap = UNSUBSCRIBE_LIMITS[0].requests;
    await t.t.db
      .insertInto("audit_log")
      .values(Array.from({ length: cap }, () => ({ tenant_id: DEFAULT_TENANT_ID, user_id: u.p.userId, action: "unsubscribe.one_click", target: "message:x" })))
      .execute();
    const m = await message(t, u.mailbox, u.inbox, { url: `http://list.test:${port}/u`, oneClick: true });
    const r = await call(t, u.p, "POST", `messages/${m.id}/unsubscribe`);
    expect([r.status, (r.body.error as Json).code]).toEqual([429, "rate_limited"]);
    expect(hits).toHaveLength(0);
    const v = await user();
    const n = await message(t, v.mailbox, v.inbox, { url: `http://list.test:${port}/u`, oneClick: true });
    expect((await call(t, v.p, "POST", `messages/${n.id}/unsubscribe`)).status).toBe(200);
  });
});
