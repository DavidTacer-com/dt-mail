import { describe, expect, it } from "vitest";
import { authorizationServerMetadata, protectedResourceMetadata } from "@dt-mail/core";
import { authorizationServer, protectedResource } from "./well-known";

const req = (host: string) => new Request("http://internal/x", { headers: { host } });

describe("well-known documents on the web host", () => {
  it("equal the api's documents for the request's host", async () => {
    const prm = protectedResource(req("dtmail.example.com"), ["api", "mcp"]);
    expect(await prm.json()).toEqual(protectedResourceMetadata("https://dtmail.example.com"));
    expect(await protectedResource(req("dtmail.example.com"), undefined).json()).toEqual(protectedResourceMetadata("https://dtmail.example.com"));
    expect(await authorizationServer(req("localhost:3000")).json()).toEqual(authorizationServerMetadata("http://localhost:3000"));
  });
  it("404 for another resource path or a malformed host", () => {
    expect(protectedResource(req("dtmail.example.com"), ["api", "v1"]).status).toBe(404);
    expect(authorizationServer(req("evil.com/x")).status).toBe(404);
  });
});
