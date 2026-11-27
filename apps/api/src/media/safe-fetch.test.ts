import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchRemoteImage, type FetchFailure } from "./safe-fetch.js";
import { defaultFetchPolicy, isPublicAddress, type FetchPolicy, type ResolvedAddress } from "./ssrf.js";

// A local upstream on 127.0.0.1. The test policy allows exactly that address and port, so every other internal
// address keeps the real guard; fake DNS names map to addresses per test.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
let server: Server;
let port: number;
const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
let routes: Record<string, (res: import("node:http").ServerResponse) => void> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ url: req.url!, headers: req.headers });
    const route = routes[req.url!];
    if (route) route(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  seen.length = 0;
  routes = { "/a.png": (res) => res.writeHead(200, { "content-type": "image/png" }).end(PNG) };
});

function policy(dns: Record<string, string[] | (() => string[])>, calls: string[] = []): FetchPolicy {
  return {
    async resolve(host) {
      calls.push(host);
      const entry = dns[host];
      if (!entry) throw new Error("ENOTFOUND");
      const list = typeof entry === "function" ? entry() : entry;
      return list.map((address): ResolvedAddress => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    isAllowedAddress: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
    ports: new Set([port]),
  };
}

const fails = async (p: Promise<unknown>, reason: FetchFailure) => expect(p).rejects.toMatchObject({ name: "ImageFetchError", reason });

describe("fetchRemoteImage", () => {
  it("fetches through the pinned address and sends nothing of the user", async () => {
    const got = await fetchRemoteImage(`http://img.test:${port}/a.png`, policy({ "img.test": ["127.0.0.1"] }));
    expect(got.body.equals(PNG)).toBe(true);
    expect(seen).toHaveLength(1);
    const h = seen[0]!.headers;
    expect(h["user-agent"]).toBe("DT-Mail-Image-Proxy/1");
    expect(h.host).toBe(`img.test:${port}`);
    expect(h.cookie).toBeUndefined();
    expect(h.referer).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h["accept-encoding"]).toBe("identity");
  });

  it("the real policy refuses loopback in every spelling; nothing reaches the server", async () => {
    const real = { ...defaultFetchPolicy, ports: new Set([port]) };
    for (const host of ["127.0.0.1", "localhost", "[::1]", "[::ffff:127.0.0.1]", "0x7f000001", "2130706433", "127.1", "0.0.0.0"]) {
      await fails(fetchRemoteImage(`http://${host}:${port}/a.png`, real), "blocked");
    }
    expect(seen).toHaveLength(0);
  });

  it("refuses other schemes, credentials and ports", async () => {
    const p = policy({ "img.test": ["127.0.0.1"] });
    for (const url of ["file:///etc/passwd", "ftp://img.test/a.png", "gopher://img.test:70/", "data:image/png;base64,AAAA", `http://u:p@img.test:${port}/a.png`, "http://img.test:22/a.png", "not a url"]) {
      await fails(fetchRemoteImage(url, p), "blocked");
    }
    expect(seen).toHaveLength(0);
  });

  it("a host with any internal answer is refused as a whole", async () => {
    await fails(fetchRemoteImage(`http://mixed.test:${port}/a.png`, policy({ "mixed.test": ["127.0.0.1", "10.0.0.1"] })), "blocked");
    await fails(fetchRemoteImage(`http://meta.test:${port}/a.png`, policy({ "meta.test": ["169.254.169.254"] })), "blocked");
    await fails(fetchRemoteImage(`http://none.test:${port}/a.png`, policy({ "none.test": [] })), "blocked");
    await fails(fetchRemoteImage(`http://unknown.test:${port}/a.png`, policy({})), "upstream");
    expect(seen).toHaveLength(0);
  });

  it("DNS rebinding: resolved once per hop, the connection uses the checked address", async () => {
    let n = 0;
    const calls: string[] = [];
    // First answer allowed, every later answer internal: a second lookup at connect time would reach 10.0.0.1.
    const p = policy({ "rebind.test": () => (n++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"]) }, calls);
    const got = await fetchRemoteImage(`http://rebind.test:${port}/a.png`, p);
    expect(got.body.equals(PNG)).toBe(true);
    expect(calls).toEqual(["rebind.test"]);
    expect(seen).toHaveLength(1);
  });

  it("redirects: checked again on every hop, at most 3", async () => {
    routes["/r1"] = (res) => res.writeHead(302, { location: "/r2" }).end();
    routes["/r2"] = (res) => res.writeHead(301, { location: `http://img.test:${port}/r3` }).end();
    routes["/r3"] = (res) => res.writeHead(307, { location: "/a.png" }).end();
    routes["/r4"] = (res) => res.writeHead(308, { location: "/r1" }).end();
    routes["/to-internal"] = (res) => res.writeHead(302, { location: `http://evil.test:${port}/a.png` }).end();
    routes["/to-literal"] = (res) => res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
    routes["/to-mapped"] = (res) => res.writeHead(302, { location: `http://[::ffff:10.0.0.1]:${port}/a.png` }).end();
    routes["/to-file"] = (res) => res.writeHead(302, { location: "file:///etc/passwd" }).end();
    const p = policy({ "img.test": ["127.0.0.1"], "evil.test": ["192.168.0.10"] });
    expect((await fetchRemoteImage(`http://img.test:${port}/r1`, p)).body.equals(PNG)).toBe(true); // 3 redirects
    await fails(fetchRemoteImage(`http://img.test:${port}/r4`, p), "redirects"); // 4
    for (const path of ["/to-internal", "/to-literal", "/to-mapped", "/to-file"]) await fails(fetchRemoteImage(`http://img.test:${port}${path}`, p), "blocked");
  });

  it("an aborted signal (client gone) stops the fetch", async () => {
    routes["/slow2"] = () => undefined;
    const ctl = new AbortController();
    const p = fetchRemoteImage(`http://img.test:${port}/slow2`, policy({ "img.test": ["127.0.0.1"] }), { signal: ctl.signal });
    setTimeout(() => ctl.abort(), 50);
    await fails(p, "upstream");
  });

  it("pins an IPv4 answer when the host has both", async () => {
    const got = await fetchRemoteImage(`http://dual.test:${port}/a.png`, policy({ "dual.test": ["2606:4700:4700::1111", "127.0.0.1"] }));
    expect(got.body.equals(PNG)).toBe(true);
  });

  it("size and time caps; non-200 answers", async () => {
    const p = policy({ "img.test": ["127.0.0.1"] });
    routes["/big-declared"] = (res) => res.writeHead(200, { "content-length": "2000" }).end(Buffer.alloc(2000));
    routes["/big-chunked"] = (res) => {
      res.writeHead(200);
      for (let i = 0; i < 4; i++) res.write(Buffer.alloc(600));
      res.end();
    };
    routes["/slow"] = () => undefined; // never answers
    routes["/drip"] = (res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write("x"), 50);
      res.on("close", () => clearInterval(t));
    };
    routes["/500"] = (res) => res.writeHead(500).end();
    await fails(fetchRemoteImage(`http://img.test:${port}/big-declared`, p, { maxBytes: 1000 }), "too_large");
    await fails(fetchRemoteImage(`http://img.test:${port}/big-chunked`, p, { maxBytes: 1000 }), "too_large");
    await fails(fetchRemoteImage(`http://img.test:${port}/slow`, p, { idleTimeoutMs: 200 }), "timeout");
    await fails(fetchRemoteImage(`http://img.test:${port}/drip`, p, { totalTimeoutMs: 300 }), "timeout");
    await fails(fetchRemoteImage(`http://img.test:${port}/500`, p), "upstream");
    await fails(fetchRemoteImage(`http://img.test:${port}/missing`, p), "upstream");
  });
});
