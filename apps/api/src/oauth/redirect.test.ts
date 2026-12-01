import { describe, expect, it } from "vitest";
import { parseRedirectUri, redirectUriMatches } from "./redirect.js";

describe("redirect URIs", () => {
  it("accept https and loopback http only", () => {
    expect(parseRedirectUri("https://claude.ai/api/mcp/auth_callback")).not.toBeNull();
    expect(parseRedirectUri("http://localhost:3118/callback")).not.toBeNull();
    expect(parseRedirectUri("http://127.0.0.1/callback")).not.toBeNull();
    for (const bad of ["http://example.com/cb", "https://x.example/cb#frag", "https://u:p@x.example/cb", "myapp://cb", "javascript:alert(1)", "https://localhost/cb", "/relative", "x".repeat(2001)]) {
      expect(parseRedirectUri(bad), bad).toBeNull();
    }
  });
  it("match exactly, except the port of a loopback URI", () => {
    expect(redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(redirectUriMatches("https://claude.ai/cb", "https://claude.ai:8443/cb")).toBe(false);
    expect(redirectUriMatches("http://localhost/callback", "http://localhost:51234/callback")).toBe(true);
    expect(redirectUriMatches("http://localhost/callback", "http://127.0.0.1:51234/callback")).toBe(false);
    expect(redirectUriMatches("http://localhost/callback", "http://localhost:51234/other")).toBe(false);
  });
});
