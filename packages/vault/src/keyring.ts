import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Master keys (key-encryption keys) of the vault (ADR-007). They live in a file outside the database and the
// repository, one `v<version>:<base64 of 32 bytes>` per line; the highest version wraps new data keys.

export const KEY_BYTES = 32;

/** Wrong or missing key configuration. Messages never contain key material. */
export class VaultConfigError extends Error {
  override name = "VaultConfigError";
}

export interface KeyRing {
  /** Version used for new data keys (the highest one). */
  readonly active: number;
  readonly versions: readonly number[];
  key(version: number): Buffer | undefined;
}

/**
 * SHA-256 fingerprints of the committed local development key(s) (`infra/local/vault/vault-keys`). They are public, so
 * production refuses them.
 */
export const DEV_KEY_FINGERPRINTS: readonly string[] = ["f29dbdae624598d53803f7d67fcf6af082ca89c4d55f0acde018adb9a52c9393"];

export const fingerprint = (key: Buffer): string => createHash("sha256").update(key).digest("hex");

const LINE = /^v([1-9][0-9]{0,4}):([A-Za-z0-9+/]{43}=)$/;

export function parseKeyFile(text: string, options: { production?: boolean } = {}): KeyRing {
  const keys = new Map<number, Buffer>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const match = LINE.exec(line);
    // Only the line number: the line itself may be a mistyped key.
    if (!match) throw new VaultConfigError(`vault key file line ${index + 1}: expected v<version>:<base64 of 32 bytes>`);
    const version = Number(match[1]);
    // 43 base64 characters and one "=" always decode to KEY_BYTES (32) bytes.
    const key = Buffer.from(match[2]!, "base64");
    if (keys.has(version)) throw new VaultConfigError(`vault key file: version ${version} appears twice`);
    const same = [...keys].find(([, k]) => k.equals(key));
    // A copied line would make a "rotation" that changes nothing.
    if (same) throw new VaultConfigError(`vault key file: version ${version} has the same key as version ${same[0]}`);
    if (options.production && DEV_KEY_FINGERPRINTS.includes(fingerprint(key))) {
      throw new VaultConfigError(`vault key file: version ${version} is the public development key; refused in production`);
    }
    keys.set(version, key);
  });
  if (keys.size === 0) throw new VaultConfigError("vault key file has no keys");
  const versions = [...keys.keys()].sort((a, b) => a - b);
  return { active: versions.at(-1)!, versions, key: (v) => keys.get(v) };
}

/** Reads the file named by `DT_VAULT_KEYS_FILE`; production (`NODE_ENV=production`) refuses the development key. */
export function loadKeyRing(env: NodeJS.ProcessEnv = process.env): KeyRing {
  const path = env.DT_VAULT_KEYS_FILE;
  if (!path) throw new VaultConfigError("vault not configured: set DT_VAULT_KEYS_FILE");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new VaultConfigError(`vault key file cannot be read (${typeof code === "string" ? code : "error"})`);
  }
  return parseKeyFile(text, { production: env.NODE_ENV === "production" });
}
