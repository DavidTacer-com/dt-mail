import { randomBytes } from "node:crypto";
import { parseKeyFile, Vault } from "@dt-mail/vault";
import { describe, expect, it } from "vitest";
import { CapabilitySigner, CapabilityUnavailableError, CapabilityUrls, type CapabilityClaims } from "./capability-urls.js";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const line = (v: number, k: Buffer) => `v${v}:${k.toString("base64")}`;
const v1 = new Vault(parseKeyFile(line(1, k1)));
const v12 = new Vault(parseKeyFile(`${line(1, k1)}\n${line(2, k2)}`));
const only2 = new Vault(parseKeyFile(line(2, k2)));
const P = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "11111111-1111-4111-8111-111111111111" };
const urls = (vault: Vault) => new CapabilityUrls({ get: () => vault });
const tokenOf = (u: string) => (u.startsWith("/api/v1/img/") ? u.slice("/api/v1/img/".length) : new URL(u, "http://x").searchParams.get("t")!);

describe("capability URLs", () => {
  it("image URL: relative path, verifies to its claims, 1 hour expiry", () => {
    const u = urls(v1).signImageUrl(P, "m-1", "https://cdn.example/a.png?x=1");
    expect(u).toMatch(/^\/api\/v1\/img\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const claims = urls(v1).verify(tokenOf(u));
    expect(claims).toMatchObject({ kind: "img", ...P, messageId: "m-1", url: "https://cdn.example/a.png?x=1" });
    expect(claims!.exp - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(claims!.exp - Date.now()).toBeLessThanOrEqual(60 * 60_000);
  });

  it("attachment URL carries the disposition in the path and in the signed claims", () => {
    const u = urls(v1).signAttachmentUrl(P, "a-1", "inline");
    expect(u).toMatch(/^\/api\/v1\/attachments\/a-1\/content\?disposition=inline&t=/);
    expect(urls(v1).verify(tokenOf(u))).toMatchObject({ kind: "att", ...P, attachmentId: "a-1", disposition: "inline" });
  });

  it("refuses tampered, expired, foreign-key and malformed tokens", () => {
    const signer = new CapabilitySigner(v1);
    const claims: CapabilityClaims = { kind: "img", ...P, messageId: "m", url: "https://a.example/x", exp: Date.now() + 1000 };
    const t = signer.sign(claims);
    const [payload, mac] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, k: 1, ...claims, userId: "22222222-2222-4222-8222-222222222222" })).toString("base64url");
    expect(signer.verify(`${forged}.${mac}`)).toBeNull();
    expect(signer.verify(`${payload}.${"A".repeat(43)}`)).toBeNull();
    expect(signer.verify(t, claims.exp)).toBeNull(); // exactly at expiry
    expect(signer.verify(t, claims.exp - 1)).not.toBeNull();
    expect(new CapabilitySigner(new Vault(parseKeyFile(line(1, randomBytes(32))))).verify(t)).toBeNull();
    for (const bad of ["", "x", "a.b", `${payload}`, `${payload}.${mac}.x`, "x".repeat(5000)]) expect(signer.verify(bad)).toBeNull();
  });

  it("survives key rotation: v1 tokens verify while v1 is loaded; new tokens use the active key", () => {
    const old = urls(v1).signImageUrl(P, "m", "https://a.example/x");
    expect(urls(v12).verify(tokenOf(old))).not.toBeNull();
    expect(urls(only2).verify(tokenOf(old))).toBeNull();
    const fresh = urls(v12).signImageUrl(P, "m", "https://a.example/x");
    expect(urls(only2).verify(tokenOf(fresh))).not.toBeNull();
  });

  it("signs only absolute http(s) URLs up to 2048 characters", () => {
    for (const bad of ["javascript:alert(1)", "data:image/png;base64,AA", "/relative.png", "cid:part1", "file:///etc/passwd", `https://a.example/${"x".repeat(2048)}`]) {
      expect(() => urls(v1).signImageUrl(P, "m", bad), bad).toThrow(TypeError);
    }
    expect(() => urls(v1).signImageUrl(P, "m", "http://a.example/x.gif")).not.toThrow();
  });

  it("without the vault key: signing throws CapabilityUnavailableError, verify returns null", () => {
    const missing = new CapabilityUrls({ get: () => { throw new Error("no key file"); } });
    expect(() => missing.signImageUrl(P, "m", "https://a.example/x")).toThrow(CapabilityUnavailableError);
    expect(missing.verify("a.b")).toBeNull();
  });
});
