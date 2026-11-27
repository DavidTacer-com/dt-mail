import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseVaultCommand } from "./cli-args.js";
import { DEV_KEY_FINGERPRINTS, fingerprint, loadKeyRing, parseKeyFile, VaultConfigError } from "./keyring.js";

const keyLine = (v: number, key = randomBytes(32)) => `v${v}:${key.toString("base64")}`;
const devFile = new URL("../../../infra/local/vault/vault-keys", import.meta.url);

function configError(fn: () => unknown, pattern: RegExp, mustNotContain?: string) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VaultConfigError);
  expect((caught as Error).message).toMatch(pattern);
  if (mustNotContain) expect((caught as Error).message).not.toContain(mustNotContain);
}

describe("key file", () => {
  it("loads versions, ignores comments and blank lines, picks the highest as active", () => {
    const k1 = randomBytes(32);
    const ring = parseKeyFile(`# comment\n\n${keyLine(1, k1)}\r\n  ${keyLine(3)}  \n${keyLine(2)}\n`);
    expect(ring.versions).toEqual([1, 2, 3]);
    expect(ring.active).toBe(3);
    expect(ring.key(1)?.equals(k1)).toBe(true);
    expect(ring.key(4)).toBeUndefined();
  });

  it("rejects malformed lines by line number without echoing the line, short keys, duplicates and empty files", () => {
    const typo = "v1:Zm9vYmFy-not-a-key";
    configError(() => parseKeyFile(`${keyLine(1)}\n${typo}`), /line 2: expected v<version>/, typo);
    configError(() => parseKeyFile(`v1:${randomBytes(31).toString("base64")}`), /line 1/);
    configError(() => parseKeyFile(`v0:${randomBytes(32).toString("base64")}`), /line 1/);
    configError(() => parseKeyFile(`${keyLine(2)}\n${keyLine(2)}`), /version 2 appears twice/);
    const same = randomBytes(32);
    configError(() => parseKeyFile(`${keyLine(1, same)}\n${keyLine(2, same)}`), /version 2 has the same key as version 1/);
    configError(() => parseKeyFile("# nothing\n"), /no keys/);
  });

  it("refuses the committed development key in production only", () => {
    const text = readFileSync(devFile, "utf8");
    const ring = parseKeyFile(text);
    expect(DEV_KEY_FINGERPRINTS).toContain(fingerprint(ring.key(1)!));
    configError(() => parseKeyFile(text, { production: true }), /public development key; refused in production/);
    expect(parseKeyFile(keyLine(1), { production: true }).active).toBe(1);
  });

  it("loadKeyRing needs DT_VAULT_KEYS_FILE and reports unreadable files by error code only", () => {
    configError(() => loadKeyRing({}), /set DT_VAULT_KEYS_FILE/);
    const dir = mkdtempSync(join(tmpdir(), "dt-vault-"));
    configError(() => loadKeyRing({ DT_VAULT_KEYS_FILE: join(dir, "missing") }), /cannot be read \(ENOENT\)/, dir);
    configError(() => loadKeyRing({ DT_VAULT_KEYS_FILE: dir }), /cannot be read \(EISDIR\)/, dir);
    writeFileSync(join(dir, "keys"), keyLine(7));
    expect(loadKeyRing({ DT_VAULT_KEYS_FILE: join(dir, "keys") }).active).toBe(7);
    configError(() => loadKeyRing({ DT_VAULT_KEYS_FILE: devFile.pathname, NODE_ENV: "production" }), /refused in production/);
  });

  it("CLI arguments", () => {
    expect(parseVaultCommand(["status"])).toBe("status");
    expect(parseVaultCommand(["rotate"])).toBe("rotate");
    for (const bad of [[], ["rotate", "x"], ["decrypt"]]) expect(() => parseVaultCommand(bad)).toThrow(/usage/);
  });
});
