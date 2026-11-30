import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { b64url } from "./b64.js";

/**
 * VAPID (RFC 8292): the application server's P-256 key, in a PEM file outside the repository (`DT_VAPID_KEY_FILE`;
 * ADR-058). The private key never leaves this module; errors never contain key material or file content.
 */
export class VapidConfigError extends Error {
  override name = "VapidConfigError";
}

export interface VapidKey {
  /** Uncompressed public point, base64url: the browser's `applicationServerKey` and the `k=` of the header. */
  readonly publicKey: string;
  /** For logs and status output: the first 16 hex of SHA-256 over the public key. */
  readonly keyId: string;
  readonly privateKey: KeyObject;
  /** `mailto:` or `https:` contact for the push services. */
  readonly subject: string;
}

export const publicKeyFingerprint = (publicKey: string): string => createHash("sha256").update(publicKey).digest("hex");

export function checkSubject(subject: string): string {
  const s = subject.trim();
  if (/^mailto:[^\s@]+@[^\s@]+$/.test(s)) return s;
  if (/^https:\/\/[^\s/]+/.test(s) && URL.canParse(s)) return s;
  throw new VapidConfigError("DT_VAPID_SUBJECT must be a mailto: address or an https: URL");
}

/** No key is committed anywhere (not even for development): tests make a throwaway one (`generateVapidPem`). */
export function parseVapidKey(pem: string, subject: string): VapidKey {
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(pem);
  } catch {
    throw new VapidConfigError("VAPID key file is not a PEM private key");
  }
  if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new VapidConfigError("VAPID key must be an EC key on P-256 (prime256v1)");
  }
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  const publicKey = b64url(point);
  return { publicKey, keyId: publicKeyFingerprint(publicKey).slice(0, 16), privateKey, subject: checkSubject(subject) };
}

/** Reads the key named by the environment; `null` when push is not configured (no file named, or no file there). */
export function loadVapidKey(env: NodeJS.ProcessEnv = process.env): VapidKey | null {
  const file = env.DT_VAPID_KEY_FILE;
  if (!file) return null;
  let pem: string;
  try {
    pem = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new VapidConfigError(`VAPID key file cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})`);
  }
  return parseVapidKey(pem, env.DT_VAPID_SUBJECT ?? "");
}

/** `Authorization: vapid t=<JWT>, k=<public key>` for one push service origin; valid 12 h (the maximum is 24 h). */
export function vapidAuthorization(endpoint: string, key: VapidKey, now = Date.now()): string {
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: key.subject })));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: key.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${key.publicKey}`;
}

/** A fresh P-256 key as PEM (SEC1, what `openssl ecparam -genkey` writes): tests and local development only. */
export function generateVapidPem(): string {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "sec1" }).toString();
}

/**
 * The key for a long-running process: loaded on first use; while missing (or unloadable) looked for again at most once a
 * minute, so a key installed later works without a restart. `onError` gets the reason once (never key material).
 */
export function lazyVapidKey(env: NodeJS.ProcessEnv = process.env, onError: (message: string) => void = () => undefined, now: () => number = Date.now): () => VapidKey | null {
  let key: VapidKey | null = null;
  let checkedAt = -Infinity;
  let reported = false;
  return () => {
    if (key || now() - checkedAt < 60_000) return key;
    checkedAt = now();
    try {
      key = loadVapidKey(env);
    } catch (err) {
      if (!reported) onError((err as Error).message);
      reported = true;
    }
    return key;
  };
}
