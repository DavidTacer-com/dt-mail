import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KEY_BYTES, type KeyRing } from "./keyring.js";

// Envelope encryption (ADR-007): every secret gets its own random 256-bit data key (DEK); the secret is sealed with
// AES-256-GCM under the DEK, and the DEK is sealed with AES-256-GCM under a versioned master key from the key ring.
// The database stores only sealed values, so a database leak alone exposes no secret.

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** nonce ‖ encrypted DEK ‖ tag */
export const WRAPPED_DEK_BYTES = NONCE_BYTES + KEY_BYTES + TAG_BYTES;
/** Upper bound of a secret in UTF-8 bytes (passwords, API keys). */
export const MAX_SECRET_BYTES = 4096;

export interface Sealed {
  keyVersion: number;
  /** nonce ‖ encrypted DEK ‖ tag, sealed under the master key `keyVersion`. */
  wrappedDek: Buffer;
  nonce: Buffer;
  /** encrypted secret ‖ tag, sealed under the DEK. */
  ciphertext: Buffer;
}

/**
 * Seal or open failed. The message names the reason class only; never the secret, a key or a ciphertext. A failed
 * open means tampering, a wrong context (AAD) or a missing key version.
 */
export class VaultError extends Error {
  override name = "VaultError";
}

function gcmSeal(key: Buffer, plaintext: Buffer, aad: Buffer): { nonce: Buffer; sealed: Buffer } {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { nonce, sealed };
}

function gcmOpen(key: Buffer, nonce: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (nonce.length !== NONCE_BYTES || sealed.length < TAG_BYTES) throw new VaultError("sealed value is malformed");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultError("sealed value failed authentication");
  }
}

// The DEK is bound to its key version as well as to the context, so a row cannot claim another version.
const dekAad = (context: string, version: number) => Buffer.from(`dt-mail/dek/v1|${context}|k${version}`, "utf8");
const dataAad = (context: string) => Buffer.from(`dt-mail/secret/v1|${context}`, "utf8");

export class Vault {
  constructor(readonly keys: KeyRing) {}

  /**
   * Seals `secret`. `context` binds the result to where it is stored (credential id, tenant, purpose): opening it
   * with another context fails, so sealed values cannot be swapped between rows.
   */
  seal(secret: string, context: string): Sealed {
    const plaintext = Buffer.from(secret, "utf8");
    if (plaintext.length === 0 || plaintext.length > MAX_SECRET_BYTES) {
      throw new VaultError(`secret must be 1–${MAX_SECRET_BYTES} bytes`);
    }
    const dek = randomBytes(KEY_BYTES);
    try {
      const data = gcmSeal(dek, plaintext, dataAad(context));
      return { keyVersion: this.keys.active, wrappedDek: this.wrap(dek, context, this.keys.active), nonce: data.nonce, ciphertext: data.sealed };
    } finally {
      dek.fill(0);
      plaintext.fill(0);
    }
  }

  open(sealed: Sealed, context: string): string {
    const dek = this.unwrap(sealed, context);
    try {
      const plaintext = gcmOpen(dek, sealed.nonce, sealed.ciphertext, dataAad(context));
      const secret = plaintext.toString("utf8");
      plaintext.fill(0);
      return secret;
    } finally {
      dek.fill(0);
    }
  }

  /** Re-wraps the DEK under the active master key; the ciphertext of the secret stays as it is (rotation). */
  rewrap(sealed: Sealed, context: string): Sealed {
    if (sealed.keyVersion === this.keys.active) return sealed;
    const dek = this.unwrap(sealed, context);
    try {
      return { ...sealed, keyVersion: this.keys.active, wrappedDek: this.wrap(dek, context, this.keys.active) };
    } finally {
      dek.fill(0);
    }
  }

  private wrap(dek: Buffer, context: string, version: number): Buffer {
    const sealed = gcmSeal(this.masterKey(version), dek, dekAad(context, version));
    return Buffer.concat([sealed.nonce, sealed.sealed]);
  }

  private unwrap(sealed: Sealed, context: string): Buffer {
    if (sealed.wrappedDek.length !== WRAPPED_DEK_BYTES) throw new VaultError("sealed value is malformed");
    const key = this.masterKey(sealed.keyVersion);
    return gcmOpen(key, sealed.wrappedDek.subarray(0, NONCE_BYTES), sealed.wrappedDek.subarray(NONCE_BYTES), dekAad(context, sealed.keyVersion));
  }

  private masterKey(version: number): Buffer {
    const key = this.keys.key(version);
    if (!key) throw new VaultError(`master key version ${version} is not loaded`);
    return key;
  }
}
