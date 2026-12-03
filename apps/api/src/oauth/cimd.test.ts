import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPublicAddress, type FetchPolicy } from "../media/ssrf.js";
import { CimdError, cimdFetchPolicy, cleanClientName, fetchClientMetadata, fetchJwks, isCimdClientId, isSameHostJwksUri, JwksFetchError, parseClientMetadata } from "./cimd.js";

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
      return res.end(JSON.stringify({ client_id: self, client_name: "x".repeat(17_000), redirect_uris: ["https://a.example/cb"] }));
    }
    if (req.url === "/missing") {
      res.writeHead(404);
      return res.end();
    }
    if (req.url === "/down") {
      res.writeHead(503);
      return res.end();
    }
    if (req.url === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ keys: [] }));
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
    expect(meta).toEqual({ clientName: "Test client", redirectUris: ["https://a.example/cb", "http://localhost/cb"], applicationType: "native", maxAge: 86_400, auth: { method: "none" } });
  });

  it("refuses a redirect, a document over 16 KB, an HTTP error and a document naming another URL, saying which", async () => {
    await expect(fetchClientMetadata(`${base}/redirect`, localPolicy())).rejects.toEqual(new CimdError("fetch_redirect"));
    await expect(fetchClientMetadata(`${base}/big`, localPolicy())).rejects.toEqual(new CimdError("too_large"));
    await expect(fetchClientMetadata(`${base}/missing`, localPolicy())).rejects.toEqual(new CimdError("fetch_http_4xx"));
    await expect(fetchClientMetadata(`${base}/down`, localPolicy())).rejects.toEqual(new CimdError("fetch_http_5xx"));
    await expect(fetchClientMetadata(`${base}/other`, localPolicy())).rejects.toEqual(new CimdError("client_id_mismatch"));
  });

  it("fetches a JWK Set through the same guard: loopback refused by the production policy", async () => {
    expect(await fetchJwks(`${base}/jwks`, localPolicy())).toEqual({ keys: [] });
    await expect(fetchJwks(`${base}/missing`, localPolicy())).rejects.toEqual(new JwksFetchError("fetch_http_4xx"));
    await expect(fetchJwks(`${base}/jwks`, cimdFetchPolicy)).rejects.toEqual(new JwksFetchError("fetch_blocked"));
    await expect(fetchJwks("https://10.0.0.8/jwks.json", cimdFetchPolicy)).rejects.toEqual(new JwksFetchError("fetch_blocked"));
  });

  it("with the production policy, never connects to loopback, private or link-local targets, or other ports", async () => {
    for (const url of [`${base}/doc`, "https://127.0.0.1/doc", "https://10.0.0.8/doc", "https://192.168.1.1/doc", "https://169.254.169.254/latest", "https://[::1]/doc", "https://[fd00::1]/doc", "https://8.8.8.8:8443/doc"]) {
      await expect(fetchClientMetadata(url, cimdFetchPolicy), url).rejects.toEqual(new CimdError("fetch_blocked"));
    }
  });

  it("refuses a public name that resolves (also) to a private address", async () => {
    const rebinding: FetchPolicy = { resolve: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.1.2.3", family: 4 }], isAllowedAddress: isPublicAddress, ports: new Set([443]) };
    await expect(fetchClientMetadata("https://client.example/doc", rebinding)).rejects.toEqual(new CimdError("fetch_blocked"));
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
  const reason = (doc: unknown) => {
    try {
      parseClientMetadata(id, doc);
    } catch (e) {
      return (e as CimdError).reason;
    }
    return "accepted";
  };
  const cb = ["https://a.example/cb"];
  it("require redirect URIs by our rules", () => {
    expect(reason({ client_id: id, redirect_uris: [] })).toBe("redirect_uris");
    expect(reason({ client_id: id, redirect_uris: ["http://evil.example/cb"] })).toBe("redirect_uris");
    expect(reason({ client_id: "https://other.example/c.json", redirect_uris: cb })).toBe("client_id_mismatch");
    expect(reason([1])).toBe("not_json");
    expect(parseClientMetadata(id, { client_id: id, redirect_uris: cb }, "no-store").maxAge).toBe(300);
  });

  // ChatGPT's document as the Owner copied it on 2026-12-03 (public metadata, no secret in it).
  const chatgpt = {
    client_id: "https://chatgpt.com/oauth/client.json",
    client_uri: "https://chatgpt.com/",
    redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
    response_types: ["code"],
    client_name: "ChatGPT",
    logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
    token_endpoint_auth_signing_alg: "RS256",
    jwks_uri: "https://chatgpt.com/oauth/jwks.json",
  };
  it("accept ChatGPT's document as a private_key_jwt client with its jwks_uri and alg", () => {
    expect(parseClientMetadata(chatgpt.client_id, chatgpt)).toMatchObject({
      clientName: "ChatGPT",
      redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      applicationType: "web",
      auth: { method: "private_key_jwt", jwksUri: "https://chatgpt.com/oauth/jwks.json", signingAlg: "RS256" },
    });
  });
  it("refuse secrets, secret methods, other auth methods, a bad alg, and a jwks_uri off the client's host", () => {
    const pk = { client_id: id, redirect_uris: cb, token_endpoint_auth_method: "private_key_jwt", jwks_uri: "https://client.example/jwks.json" };
    expect(reason(pk)).toBe("accepted");
    expect(reason({ ...pk, client_secret: "s" })).toBe("client_secret");
    expect(reason({ client_id: id, redirect_uris: cb, client_secret: "s" })).toBe("client_secret");
    for (const m of ["client_secret_post", "client_secret_basic", "client_secret_jwt", "tls_client_auth", 7]) {
      expect(reason({ client_id: id, redirect_uris: cb, token_endpoint_auth_method: m }), String(m)).toBe("unsupported_auth_method");
    }
    for (const alg of ["none", "HS256", "RS512", "PS256"]) expect(reason({ ...pk, token_endpoint_auth_signing_alg: alg }), alg).toBe("signing_alg");
    for (const uri of [undefined, "https://evil.example/jwks.json", "https://sub.client.example/jwks.json", "http://client.example/jwks.json", "https://client.example:8443/jwks.json", "https://u@client.example/jwks.json", "https://client.example/jwks.json?x=1", "https://client.example/jwks.json#k"]) {
      expect(reason({ ...pk, jwks_uri: uri }), String(uri)).toBe("jwks_uri");
    }
    expect(isSameHostJwksUri(id, "https://client.example/.well-known/jwks.json")).toBe(true);
    expect(reason({ ...pk, grant_types: ["urn:ietf:params:oauth:grant-type:jwt-bearer"] })).toBe("grant_types");
  });
  it("clean names of control and bidi characters", () => {
    expect(cleanClientName("  Claude\u202e  Code\u0007 ")).toBe("Claude Code");
    expect(cleanClientName("\u200b")).toBeNull();
    expect(cleanClientName(42)).toBeNull();
    expect(cleanClientName("a".repeat(150))).toHaveLength(100);
  });
});
