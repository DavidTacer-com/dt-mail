import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPublicAddress, type FetchPolicy } from "../media/ssrf.js";
import { CimdError, cimdFetchPolicy, cleanClientName, fetchClientMetadata, isCimdClientId, parseClientMetadata } from "./cimd.js";

// The CIMD fetch must go through the SSRF guard only (TASK-042-1, coordinator's note): private, loopback and
// redirect targets are refused; the document must name itself.

let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    const self = `${base}${req.url}`;
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/doc" });
      return res.end();
    }
    if (req.url === "/big") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ client_id: self, client_name: "x".repeat(6000), redirect_uris: ["https://a.example/cb"] }));
    }
    if (req.url === "/other") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ client_id: "https://evil.example/doc", redirect_uris: ["https://a.example/cb"] }));
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "max-age=999999" });
    res.end(JSON.stringify({ client_id: self, client_name: "Test client", redirect_uris: ["https://a.example/cb", "http://localhost/cb"], application_type: "native" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** Like production but loopback allowed on the test server's port: proves the fetch path itself. */
const localPolicy = (): FetchPolicy => ({
  resolve: async () => [{ address: "127.0.0.1", family: 4 }],
  isAllowedAddress: (ip) => ip === "127.0.0.1",
  ports: new Set([Number(new URL(base).port)]),
});

describe("fetchClientMetadata", () => {
  it("reads a document that names itself, caps the cache time at 24 h", async () => {
    const meta = await fetchClientMetadata(`${base}/doc`, localPolicy());
    expect(meta).toEqual({ clientName: "Test client", redirectUris: ["https://a.example/cb", "http://localhost/cb"], applicationType: "native", maxAge: 86_400 });
  });

  it("refuses a redirect, a document over 5 KB, and a document naming another URL", async () => {
    await expect(fetchClientMetadata(`${base}/redirect`, localPolicy())).rejects.toEqual(new CimdError("fetch"));
    await expect(fetchClientMetadata(`${base}/big`, localPolicy())).rejects.toEqual(new CimdError("fetch"));
    await expect(fetchClientMetadata(`${base}/other`, localPolicy())).rejects.toEqual(new CimdError("document"));
  });

  it("with the production policy, never connects to loopback, private or link-local targets, or other ports", async () => {
    for (const url of [`${base}/doc`, "https://127.0.0.1/doc", "https://10.0.0.8/doc", "https://192.168.1.1/doc", "https://169.254.169.254/latest", "https://[::1]/doc", "https://[fd00::1]/doc", "https://8.8.8.8:8443/doc"]) {
      await expect(fetchClientMetadata(url, cimdFetchPolicy), url).rejects.toEqual(new CimdError("fetch"));
    }
  });

  it("refuses a public name that resolves (also) to a private address", async () => {
    const rebinding: FetchPolicy = { resolve: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.1.2.3", family: 4 }], isAllowedAddress: isPublicAddress, ports: new Set([443]) };
    await expect(fetchClientMetadata("https://client.example/doc", rebinding)).rejects.toEqual(new CimdError("fetch"));
  });
});

describe("document rules", () => {
  const id = "https://client.example/oauth/client.json";
  it("accept https client ids with a path only", () => {
    expect(isCimdClientId(id)).toBe(true);
    for (const bad of ["https://client.example", "https://client.example/", "http://client.example/c.json", "https://u@client.example/c.json", "https://client.example/c.json?x=1", "https://client.example/c.json#f", "random-dcr-id"]) {
      expect(isCimdClientId(bad), bad).toBe(false);
    }
  });
  it("require redirect URIs by our rules and a public client", () => {
    expect(() => parseClientMetadata(id, { client_id: id, redirect_uris: [] })).toThrow(CimdError);
    expect(() => parseClientMetadata(id, { client_id: id, redirect_uris: ["http://evil.example/cb"] })).toThrow(CimdError);
    expect(() => parseClientMetadata(id, { client_id: id, redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "private_key_jwt" })).toThrow(CimdError);
    expect(parseClientMetadata(id, { client_id: id, redirect_uris: ["https://a.example/cb"] }, "no-store").maxAge).toBe(300);
  });
  it("clean names of control and bidi characters", () => {
    expect(cleanClientName("  Claude\u202e  Code\u0007 ")).toBe("Claude Code");
    expect(cleanClientName("\u200b")).toBeNull();
    expect(cleanClientName(42)).toBeNull();
    expect(cleanClientName("a".repeat(150))).toHaveLength(100);
  });
});
