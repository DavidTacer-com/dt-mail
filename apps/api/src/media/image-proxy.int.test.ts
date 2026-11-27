import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { signer, userWithMessage, type Owned } from "./media.int.test-util.js";
import { IMAGE_FETCH_POLICY, isPublicAddress, type FetchPolicy } from "./ssrf.js";

// The image proxy end to end: capability checks, SSRF guard and response headers, against a local upstream. The test
// policy allows 127.0.0.1 on the upstream's port only (fake DNS names map to it); all else keeps the real guard.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');
let upstream: Server;
let port = 0;
const hits: { url: string; headers: IncomingHttpHeaders }[] = [];
const dns: Record<string, string[]> = { "img.test": ["127.0.0.1"], "evil.test": ["10.0.0.5"] };
const policy: FetchPolicy = {
  resolve: async (host) => (dns[host] ?? []).map((address) => ({ address, family: 4 as const })),
  isAllowedAddress: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
  get ports() {
    return new Set([port]);
  },
};

let t: IntApp;
let caps: CapabilityUrls;
beforeAll(async () => {
  upstream = createServer((req, res) => {
    hits.push({ url: req.url!, headers: req.headers });
    if (req.url === "/a.png") res.writeHead(200, { "content-type": "image/svg+xml", "set-cookie": "track=1" }).end(PNG);
    else if (req.url === "/x.svg") res.writeHead(200, { "content-type": "image/svg+xml" }).end(SVG);
    else if (req.url === "/page") res.writeHead(200, { "content-type": "image/png" }).end("<html><script>alert(1)</script></html>");
    else if (req.url === "/to-evil") res.writeHead(302, { location: `http://evil.test:${port}/a.png` }).end();
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  port = (upstream.address() as AddressInfo).port;
  t = await createIntApp([], { overrides: [[IMAGE_FETCH_POLICY, policy]] });
  caps = t.app.get(CapabilityUrls);
});
afterAll(async () => {
  await t.close();
  await new Promise<void>((r) => upstream.close(() => r()));
});
beforeEach(() => {
  hits.length = 0;
});

const img = (o: Owned, path = "/a.png") => caps.signImageUrl(o, o.messageId, `http://img.test:${port}${path}`);
const get = (path: string, headers: Record<string, string> = {}) => fetch(`${t.url}${path}`, { headers, redirect: "manual" });

describe("GET /api/v1/img/:token", () => {
  it("serves the image with the sniffed type and safe headers; nothing of the user goes upstream", async () => {
    const o = await userWithMessage(t.t);
    const res = await get(img(o), { cookie: "__Host-dt_session=secret", referer: "https://dtmail.example/inbox", "user-agent": "Mozilla/5.0 (UserBrowser)" });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    expect(res.headers.get("content-type")).toBe("image/png"); // not the upstream's image/svg+xml
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(hits).toHaveLength(1);
    const h = hits[0]!.headers;
    expect([h.cookie, h.referer, h["x-forwarded-for"]]).toEqual([undefined, undefined, undefined]);
    expect(h["user-agent"]).toBe("DT-Mail-Image-Proxy/1");
  });

  it("expired, tampered, wrong-kind and malformed tokens are 404 and fetch nothing", async () => {
    const o = await userWithMessage(t.t);
    const url = `http://img.test:${port}/a.png`;
    const expired = signer.sign({ kind: "img", tenantId: o.tenantId, userId: o.userId, messageId: o.messageId, url, exp: Date.now() - 1000 });
    const good = img(o).split("/").at(-1)!;
    const [payload, mac] = good.split(".");
    const tampered = `${payload}.${mac!.slice(0, -2)}${mac!.at(-2) === "A" ? "B" : "A"}${mac!.at(-1)}`;
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<string, unknown>;
    const reurl = `${Buffer.from(JSON.stringify({ ...claims, url: "http://img.test:1/other" })).toString("base64url")}.${mac}`;
    const att = signer.sign({ kind: "att", tenantId: o.tenantId, userId: o.userId, attachmentId: o.messageId, disposition: "inline", exp: Date.now() + 60_000 });
    for (const token of [expired, tampered, reurl, att, "x", "a.b", "A".repeat(5000)]) {
      const res = await get(`/api/v1/img/${token}`);
      expect(res.status, token.slice(0, 20)).toBe(token.length > 4096 ? 400 : 404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(token.length > 4096 ? "validation_failed" : "not_found");
    }
    expect(hits).toHaveLength(0);
  });

  it("wrong user, another tenant's host, a deleted message and a suspended user are 404", async () => {
    const a = await userWithMessage(t.t);
    const b = await userWithMessage(t.t);
    const url = `http://img.test:${port}/a.png`;
    // b's token naming a's message
    const foreign = caps.signImageUrl({ tenantId: b.tenantId, userId: b.userId }, a.messageId, url);
    expect((await get(foreign)).status).toBe(404);
    // a token of another tenant presented on the default tenant's host
    const { id: other } = await t.t.db.insertInto("tenants").values({ name: "Other", slug: `o${Date.now()}`, primary_domain: `o${Date.now()}.example` }).returning("id").executeTakeFirstOrThrow();
    const c = await userWithMessage(t.t, other);
    expect((await get(img(c))).status).toBe(404);
    // suspended user
    const tok = img(b);
    await t.t.db.updateTable("users").set({ status: "suspended" }).where("id", "=", b.userId).execute();
    expect((await get(tok)).status).toBe(404);
    // deleted message
    const tok2 = img(a);
    await t.t.db.deleteFrom("messages").where("id", "=", a.messageId).execute();
    expect((await get(tok2)).status).toBe(404);
    expect(hits).toHaveLength(0);
    expect(other).not.toBe(DEFAULT_TENANT_ID);
  });

  it("SVG and HTML are never served; internal redirect targets are refused", async () => {
    const o = await userWithMessage(t.t);
    expect((await get(img(o, "/x.svg"))).status).toBe(404);
    expect((await get(img(o, "/page"))).status).toBe(404);
    const r = await get(img(o, "/to-evil"));
    expect(r.status).toBe(404); // the same answer as an unreachable host: no map of internal names
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("not_found");
    expect(hits.map((h) => h.url)).toEqual(["/x.svg", "/page", "/to-evil"]);
    // A signed URL naming an internal address directly (the signer does not judge targets; the proxy does).
    const direct = caps.signImageUrl(o, o.messageId, "http://169.254.169.254/latest/meta-data/");
    expect((await get(direct)).status).toBe(404);
    const unknown = caps.signImageUrl(o, o.messageId, `http://nowhere.test:${port}/a.png`);
    const body = async (path: string) => (await (await get(path)).text()).replace(/"requestId":"[^"]+"/, "");
    expect(await body(unknown)).toBe(await body(direct));
  });
});
