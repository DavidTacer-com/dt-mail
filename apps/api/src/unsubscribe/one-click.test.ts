import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isPublicAddress, type ResolvedAddress } from "../media/ssrf.js";
import { ONE_CLICK_BODY, oneClickPolicy, postOneClick, type OneClickFailure, type OneClickPolicy } from "./one-click.js";

// TASK-061 (ADR-080). A local "sender" on 127.0.0.1 over http: the test policy allows exactly that address, port and
// scheme; everything else keeps the production rules, which are tested on their own with literal and resolved targets.

let server: Server;
let port: number;
const seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];
let routes: Record<string, (res: ServerResponse) => void> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const route = routes[req.url!.split("?")[0]!];
      if (route) route(res);
      else res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  seen.length = 0;
  routes = {
    "/u/ok": (res) => res.writeHead(200, { "content-type": "text/html" }).end("<p>bye</p>".repeat(100_000)),
    "/u/moved": (res) => res.writeHead(302, { location: `http://list.test:${port}/u/elsewhere` }).end(),
    "/u/elsewhere": (res) => res.writeHead(200).end(),
    "/u/gone": (res) => res.writeHead(410).end(),
    "/u/slow": () => undefined, // never answers
  };
});

function policy(dns: Record<string, string[]>): OneClickPolicy {
  return {
    async resolve(host) {
      const list = dns[host];
      if (!list) throw new Error("ENOTFOUND");
      return list.map((address): ResolvedAddress => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    isAllowedAddress: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
    ports: new Set([port]),
    protocols: new Set(["http:", "https:"]),
  };
}
const local = () => policy({ "list.test": ["127.0.0.1"] });
const fails = (p: Promise<unknown>, reason: OneClickFailure) => expect(p).rejects.toMatchObject({ name: "OneClickError", reason });

describe("postOneClick (RFC 8058)", () => {
  it("POSTs exactly List-Unsubscribe=One-Click with nothing of the user, and does not read the answer", async () => {
    expect(await postOneClick(`http://list.test:${port}/u/ok?id=1`, local())).toBe(200);
    expect(seen).toHaveLength(1);
    const r = seen[0]!;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/u/ok?id=1");
    expect(r.body).toBe(ONE_CLICK_BODY);
    expect(r.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(r.headers["user-agent"]).toBe("DT-Mail-Unsubscribe/1");
    for (const h of ["cookie", "authorization", "referer", "origin"]) expect(r.headers[h], h).toBeUndefined();
  });

  it("never follows a redirect: the 3xx counts as accepted and the target gets no request", async () => {
    expect(await postOneClick(`http://list.test:${port}/u/moved`, local())).toBe(302);
    expect(seen.map((s) => s.url)).toEqual(["/u/moved"]);
  });

  it("an error status, a timeout and an unknown host fail", async () => {
    await fails(postOneClick(`http://list.test:${port}/u/gone`, local()), "failed");
    await fails(postOneClick(`http://list.test:${port}/u/slow`, local(), 300), "timeout");
    await fails(postOneClick(`http://nowhere.test:${port}/u/ok`, local()), "failed");
  });

  it("refuses a host with any internal answer (also mixed with a public one) before connecting", async () => {
    const p = policy({ "mixed.test": ["93.184.216.34", "10.0.0.5"], "meta.test": ["169.254.169.254"] });
    await fails(postOneClick(`http://mixed.test:${port}/u/ok`, p), "blocked");
    await fails(postOneClick(`http://meta.test:${port}/u/ok`, p), "blocked");
    expect(seen).toHaveLength(0);
  });

  it("with the production policy: https on 443 only, public addresses only", async () => {
    for (const url of [
      `http://list.test:${port}/u/ok`, // the local server itself: http, a port other than 443, loopback
      "http://93.184.216.34/u",
      "https://127.0.0.1/u",
      "https://localhost/u",
      "https://10.1.2.3/u",
      "https://172.16.0.1/u",
      "https://192.168.0.1/u",
      "https://169.254.169.254/latest/meta-data",
      "https://100.64.0.1/u",
      "https://0.0.0.0/u",
      "https://[::1]/u",
      "https://[fd00::1]/u",
      "https://[fe80::1]/u",
      "https://[::ffff:127.0.0.1]/u",
      "https://93.184.216.34:8443/u",
      "https://user:pw@93.184.216.34/u",
      "ftp://93.184.216.34/u",
      "not a url",
    ]) {
      await fails(postOneClick(url, oneClickPolicy), "blocked");
    }
    expect(seen).toHaveLength(0);
  });
});
