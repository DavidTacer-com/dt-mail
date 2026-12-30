import { describe, expect, it } from "vitest";
import { authorizationServerMetadata, mcpChallenge, originFromHost, protectedResourceMetadata } from "./oauth.js";

describe("originFromHost", () => {
  it("is https for a public host and http for loopback, keeping the port", () => {
    expect(originFromHost("DTmail.Example.com")).toBe("https://dtmail.example.com");
    expect(originFromHost("localhost:3000")).toBe("http://localhost:3000");
    expect(originFromHost("127.0.0.1:3100")).toBe("http://127.0.0.1:3100");
    expect(originFromHost("[::1]:8080")).toBe("http://[::1]:8080");
  });
  it("refuses malformed hosts", () => {
    for (const h of [undefined, "", "a b", "evil.com/x", "evil.com@x", "x:99999999"]) expect(originFromHost(h)).toBeNull();
  });
});

describe("documents", () => {
  it("bind the resource to the MCP URL and advertise S256, public clients and CIMD; offline_access only for the AS", () => {
    const prm = protectedResourceMetadata("https://h.example");
    expect(prm).toMatchObject({ resource: "https://h.example/api/mcp", authorization_servers: ["https://h.example"] });
    expect(prm.scopes_supported).not.toContain("offline_access");
    const as = authorizationServerMetadata("https://h.example");
    expect(as).toMatchObject({
      issuer: "https://h.example",
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(as.scopes_supported).toContain("offline_access");
    expect(mcpChallenge("https://h.example", "invalid_token")).toBe(
      'Bearer error="invalid_token", resource_metadata="https://h.example/.well-known/oauth-protected-resource/api/mcp", scope="mail.read drafts.write settings.signature settings.auto_reply mail.send"',
    );
  });
});
