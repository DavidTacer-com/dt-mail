import { randomBytes } from "node:crypto";
import { parseKeyFile, Vault } from "@dt-mail/vault";
import { describe, expect, it } from "vitest";
import { CapabilitySigner, CapabilityUnavailableError, CapabilityUrls, MAX_TOKEN, type CapabilityClaims } from "./capability-urls.js";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const line = (v: number, k: Buffer) => `v${v}:${k.toString("base64")}`;
const v1 = new Vault(parseKeyFile(line(1, k1)));
const v12 = new Vault(parseKeyFile(`${line(1, k1)}\n${line(2, k2)}`));
const only2 = new Vault(parseKeyFile(line(2, k2)));
const P = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "11111111-1111-4111-8111-111111111111" };
const MSG = "22222222-2222-4222-8222-222222222222";
const ATT = "33333333-3333-4333-8333-333333333333";
const urls = (vault: Vault) => new CapabilityUrls({ get: () => vault });
const tokenOf = (u: string) => (u.startsWith("/api/v1/img/") ? u.slice("/api/v1/img/".length) : new URL(u, "http://x").searchParams.get("t")!);
const imgClaims = (over: Partial<CapabilityClaims> = {}) => ({ kind: "img", ...P, messageId: MSG, url: "https://a.example/x", exp: Date.now() + 60_000, ...over }) as CapabilityClaims;

describe("capability URLs", () => {
  it("image URL: relative path, verifies to its claims with the normalized URL, 1 hour expiry", () => {
    const u = urls(v1).signImageUrl(P, MSG, "HTTPS://CDN.Example/a b.png?x=1");
    expect(u).toMatch(/^\/api\/v1\/img\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const claims = urls(v1).verify(tokenOf(u), "img");
    expect(claims).toMatchObject({ kind: "img", ...P, messageId: MSG, url: "https://cdn.example/a%20b.png?x=1" });
    expect(claims!.exp - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(claims!.exp - Date.now()).toBeLessThanOrEqual(60 * 60_000);
  });

  it("attachment URL carries the disposition in the path and in the signed claims", () => {
    const u = urls(v1).signAttachmentUrl(P, ATT, "inline");
    expect(u).toBe(`/api/v1/attachments/${ATT}/content?disposition=inline&t=${tokenOf(u)}`);
    expect(urls(v1).verify(tokenOf(u), "att")).toMatchObject({ kind: "att", ...P, attachmentId: ATT, disposition: "inline" });
  });

  it("an image token is no attachment token and vice versa", () => {
    const img = tokenOf(urls(v1).signImageUrl(P, MSG, "https://a.example/x"));
    const att = tokenOf(urls(v1).signAttachmentUrl(P, ATT, "attachment"));
    expect(urls(v1).verify(img, "att")).toBeNull();
    expect(urls(v1).verify(att, "img")).toBeNull();
    // Even a token that carries the fields of both kinds verifies only as the kind it was signed as.
    const both = new CapabilitySigner(v1).sign({ ...imgClaims(), attachmentId: ATT, disposition: "inline" } as never);
    expect(new CapabilitySigner(v1).verify(both, "img")).not.toBeNull();
    expect(new CapabilitySigner(v1).verify(both, "att")).toBeNull();
  });

  it("refuses tampered, expired, foreign-key, non-canonical, wrong-version and malformed tokens", () => {
    const signer = new CapabilitySigner(v1);
    const claims = imgClaims({ exp: Date.now() + 1000 });
    const t = signer.sign(claims);
    const [payload, mac] = t.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ v: 1, k: 1, ...claims, userId: "44444444-4444-4444-8444-444444444444" })).toString("base64url");
    expect(signer.verify(`${forged}.${mac}`, "img")).toBeNull();
    expect(signer.verify(`${payload}.${"A".repeat(43)}`, "img")).toBeNull();
    expect(signer.verify(t, "img", claims.exp)).toBeNull(); // exactly at expiry
    expect(signer.verify(t, "img", claims.exp - 1)).not.toBeNull();
    expect(new CapabilitySigner(new Vault(parseKeyFile(line(1, randomBytes(32))))).verify(t, "img")).toBeNull();
    // The last MAC character has 2 spare bits: other spellings decode the same and must be refused.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(mac.at(-1)!);
    const sibling = `${mac.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(Buffer.from(sibling, "base64url").equals(Buffer.from(mac, "base64url"))).toBe(true);
    expect(signer.verify(`${payload}.${sibling}`, "img")).toBeNull();
    for (const bad of ["", "x", "a.b", payload, `${payload}.${mac}.x`, "x".repeat(MAX_TOKEN + 1)]) expect(signer.verify(bad, "img")).toBeNull();
  });

  it("refuses a validly signed token whose claims have the wrong shape or version", () => {
    const signer = new CapabilitySigner(v1);
    // sign() takes typed claims; a cast stands in for a future bug that signs something malformed.
    for (const bad of [{ messageId: "not-a-uuid" }, { url: 5 }, { tenantId: undefined }]) {
      expect(signer.verify(signer.sign(imgClaims(bad as never)), "img"), JSON.stringify(bad)).toBeNull();
    }
    expect(signer.verify(signer.sign({ kind: "att", ...P, attachmentId: ATT, disposition: "download" as never, exp: Date.now() + 1000 }), "att")).toBeNull();
  });

  it("survives key rotation: v1 tokens verify while v1 is loaded; new tokens use the active key", () => {
    const old = urls(v1).signImageUrl(P, MSG, "https://a.example/x");
    expect(urls(v12).verify(tokenOf(old), "img")).not.toBeNull();
    expect(urls(only2).verify(tokenOf(old), "img")).toBeNull();
    const fresh = urls(v12).signImageUrl(P, MSG, "https://a.example/x");
    expect(urls(only2).verify(tokenOf(fresh), "img")).not.toBeNull();
  });

  it("signs only absolute http(s) URLs without credentials; every signable URL gives a verifiable token", () => {
    for (const bad of ["javascript:alert(1)", "data:image/png;base64,AA", "/relative.png", "cid:part1", "file:///etc/passwd", "https://u:p@a.example/x", `https://a.example/${"x".repeat(2048)}`]) {
      expect(() => urls(v1).signImageUrl(P, MSG, bad), bad).toThrow(TypeError);
    }
    // Inflating characters are percent-encoded by normalization: at the length limit the token still verifies.
    const longest = `https://a.example/${"x".repeat(2048 - "https://a.example/".length)}`;
    expect(longest).toHaveLength(2048);
    const tok = tokenOf(urls(v1).signImageUrl(P, MSG, longest));
    expect(tok.length).toBeLessThanOrEqual(MAX_TOKEN);
    expect(urls(v1).verify(tok, "img")).not.toBeNull();
    expect(() => urls(v1).signImageUrl(P, MSG, `https://a.example/${"é".repeat(400)}`)).toThrow(/too long/);
    expect(urls(v1).verify(tokenOf(urls(v1).signImageUrl(P, MSG, `https://a.example/${'"'.repeat(300)}`)), "img")).not.toBeNull();
  });

  it("ids must be UUIDs (no path tricks such as ..)", () => {
    expect(() => urls(v1).signAttachmentUrl(P, "..", "inline")).toThrow(TypeError);
    expect(() => urls(v1).signAttachmentUrl(P, `${ATT}/../x`, "inline")).toThrow(TypeError);
    expect(() => urls(v1).signImageUrl(P, "m-1", "https://a.example/x")).toThrow(TypeError);
  });

  it("without the vault key: signing throws CapabilityUnavailableError, verify returns null even for a valid token", () => {
    const valid = tokenOf(urls(v1).signImageUrl(P, MSG, "https://a.example/x"));
    const missing = new CapabilityUrls({ get: () => { throw new Error("no key file"); } });
    expect(() => missing.signImageUrl(P, MSG, "https://a.example/x")).toThrow(CapabilityUnavailableError);
    expect(missing.verify(valid, "img")).toBeNull();
  });
});
