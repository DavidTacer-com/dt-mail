import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKeyFile } from "./keyring.js";
import { MAX_SECRET_BYTES, Vault, VaultError, type Sealed } from "./vault.js";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const line = (v: number, k: Buffer) => `v${v}:${k.toString("base64")}`;
const v1 = new Vault(parseKeyFile(line(1, k1)));
const v12 = new Vault(parseKeyFile(`${line(1, k1)}\n${line(2, k2)}`));
const only2 = new Vault(parseKeyFile(line(2, k2)));
const CTX = "credential|id-1|tenant-1|mailbox_password";
const SECRET = "Pässwörd-marker-91f3 🔑";

function vaultError(fn: () => unknown, pattern: RegExp) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VaultError);
  expect((caught as Error).message).toMatch(pattern);
  expect((caught as Error).message).not.toContain(SECRET);
}

const flip = (b: Buffer, at = 0) => {
  const c = Buffer.from(b);
  c[at] = c[at]! ^ 1;
  return c;
};

describe("Vault", () => {
  it("round-trips a secret; the sealed value contains neither the secret nor the data key in clear", () => {
    const sealed = v1.seal(SECRET, CTX);
    expect(sealed.keyVersion).toBe(1);
    expect(sealed.wrappedDek).toHaveLength(60);
    expect(sealed.nonce).toHaveLength(12);
    expect(sealed.ciphertext).toHaveLength(Buffer.byteLength(SECRET) + 16);
    expect(v1.open(sealed, CTX)).toBe(SECRET);
    const all = Buffer.concat([sealed.wrappedDek, sealed.nonce, sealed.ciphertext]);
    expect(all.includes(Buffer.from("marker-91f3"))).toBe(false);
    expect(all.includes(k1)).toBe(false);
  });

  it("uses a fresh data key and nonce every time", () => {
    const a = v1.seal(SECRET, CTX);
    const b = v1.seal(SECRET, CTX);
    expect(a.wrappedDek.equals(b.wrappedDek)).toBe(false);
    expect(a.nonce.equals(b.nonce)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it("fails on any tampered part, a wrong context, a wrong key or a claimed other version", () => {
    const s = v1.seal(SECRET, CTX);
    const bad: [string, Sealed][] = [
      ["ciphertext", { ...s, ciphertext: flip(s.ciphertext) }],
      ["tag", { ...s, ciphertext: flip(s.ciphertext, s.ciphertext.length - 1) }],
      ["nonce", { ...s, nonce: flip(s.nonce) }],
      ["wrapped dek", { ...s, wrappedDek: flip(s.wrappedDek, 20) }],
      ["dek nonce", { ...s, wrappedDek: flip(s.wrappedDek, 0) }],
      ["dek tag", { ...s, wrappedDek: flip(s.wrappedDek, 59) }],
    ];
    for (const [, sealed] of bad) vaultError(() => v1.open(sealed, CTX), /failed authentication/);
    vaultError(() => v1.open(s, "credential|id-2|tenant-1|mailbox_password"), /failed authentication/);
    vaultError(() => new Vault(parseKeyFile(line(1, randomBytes(32)))).open(s, CTX), /failed authentication/);
    // Same DEK wrap claimed as version 2: the version is bound into the wrap.
    // (A ring built by hand: the key file refuses one key under two versions.)
    const k2claims = new Vault({ active: 2, versions: [1, 2], key: (v) => (v === 1 || v === 2 ? k1 : undefined) });
    vaultError(() => k2claims.open({ ...s, keyVersion: 2 }, CTX), /failed authentication/);
    vaultError(() => only2.open(s, CTX), /master key version 1 is not loaded/);
    vaultError(() => v1.open({ ...s, wrappedDek: s.wrappedDek.subarray(1) }, CTX), /malformed/);
    vaultError(() => v1.open({ ...s, nonce: Buffer.alloc(11) }, CTX), /malformed/);
    vaultError(() => v1.open({ ...s, ciphertext: s.ciphertext.subarray(0, 15) }, CTX), /malformed/);
  });

  it("accepts 1 and 4096 bytes, rejects 0 and 4097", () => {
    expect(v1.open(v1.seal("x", CTX), CTX)).toBe("x");
    const max = "é".repeat(MAX_SECRET_BYTES / 2);
    expect(v1.open(v1.seal(max, CTX), CTX)).toBe(max);
    vaultError(() => v1.seal("", CTX), /1–4096 bytes/);
    expect(() => v1.seal(`${max}x`, CTX)).toThrow(/1–4096 bytes/);
  });

  it("rewrap moves the data key to the active version and keeps the secret ciphertext", () => {
    const old = v1.seal(SECRET, CTX);
    const rewrapped = v12.rewrap(old, CTX);
    expect(rewrapped.keyVersion).toBe(2);
    expect(rewrapped.ciphertext.equals(old.ciphertext)).toBe(true);
    expect(rewrapped.wrappedDek.equals(old.wrappedDek)).toBe(false);
    // After the old key is gone, the rewrapped value still opens; the old one does not.
    expect(only2.open(rewrapped, CTX)).toBe(SECRET);
    vaultError(() => only2.open(old, CTX), /version 1 is not loaded/);
    expect(v12.rewrap(rewrapped, CTX)).toBe(rewrapped);
    vaultError(() => v12.rewrap(old, "credential|other|tenant-1|mailbox_password"), /failed authentication/);
    expect(v12.seal(SECRET, CTX).keyVersion).toBe(2);
  });

  it("the secret's own AAD binds the context even when the data key unwraps (defence in depth)", () => {
    // Built by hand: DEK wrapped for context B, secret sealed with the DEK for context A.
    const gcm = (key: Buffer, data: Buffer, aad: string) => {
      const nonce = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
      c.setAAD(Buffer.from(aad));
      return { nonce, sealed: Buffer.concat([c.update(data), c.final(), c.getAuthTag()]) };
    };
    const ctxB = "credential|id-2|tenant-1|mailbox_password";
    const dek = randomBytes(32);
    const wrap = gcm(k1, dek, `dt-mail/dek/v1|${ctxB}|k1`);
    const dataForB = gcm(dek, Buffer.from(SECRET), `dt-mail/secret/v1|${ctxB}`);
    const dataForA = gcm(dek, Buffer.from(SECRET), `dt-mail/secret/v1|${CTX}`);
    const sealed = (d: { nonce: Buffer; sealed: Buffer }): Sealed => ({ keyVersion: 1, wrappedDek: Buffer.concat([wrap.nonce, wrap.sealed]), nonce: d.nonce, ciphertext: d.sealed });
    expect(v1.open(sealed(dataForB), ctxB)).toBe(SECRET); // the hand-built format is the real one
    vaultError(() => v1.open(sealed(dataForA), ctxB), /failed authentication/);
  });
});
