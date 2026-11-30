import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from "node:crypto";
import { fromB64url } from "./b64.js";

/**
 * Message encryption for Web Push (RFC 8291) with the aes128gcm content coding (RFC 8188), `node:crypto` only.
 * One record: the payload must fit `RECORD_SIZE - 17` bytes (16 tag + 1 delimiter).
 */
export const RECORD_SIZE = 4096;
export const MAX_PLAINTEXT = RECORD_SIZE - 17;

/** A subscription's public keys as the browser gives them (`PushSubscription.toJSON().keys`). */
export interface SubscriptionKeys {
  /** The user agent's P-256 public key, uncompressed point (65 bytes), base64url. */
  p256dh: string;
  /** The 16-byte authentication secret, base64url. */
  auth: string;
}

export class PushKeyError extends Error {
  override name = "PushKeyError";
}

/** Validates and decodes subscription keys; the message never contains the keys. */
export function decodeKeys(keys: SubscriptionKeys): { uaPublic: Buffer; authSecret: Buffer } {
  let uaPublic: Buffer;
  let authSecret: Buffer;
  try {
    uaPublic = fromB64url(keys.p256dh);
    authSecret = fromB64url(keys.auth);
  } catch {
    throw new PushKeyError("subscription keys are not base64url");
  }
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new PushKeyError("p256dh is not an uncompressed P-256 point");
  if (authSecret.length !== 16) throw new PushKeyError("auth is not 16 bytes");
  // Rejects a point that is not on the curve (computeSecret would throw later, with less context).
  try {
    const probe = createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(uaPublic);
  } catch {
    throw new PushKeyError("p256dh is not a point on P-256");
  }
  return { uaPublic, authSecret };
}

const info = (label: string) => Buffer.from(`Content-Encoding: ${label}\0`, "latin1");

function derive(ecdhSecret: Buffer, authSecret: Buffer, uaPublic: Buffer, asPublic: Buffer, salt: Buffer) {
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, info("aes128gcm"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, info("nonce"), 12));
  return { cek, nonce };
}

/**
 * Encrypts `plaintext` for one subscription. A fresh sender key pair and salt per message unless given (only the RFC's
 * test vector gives them). Returns the request body: header (salt, record size, key id = sender public key) + record.
 */
export function encryptPayload(plaintext: Buffer, keys: SubscriptionKeys, fixed: { salt?: Buffer; senderPrivate?: Buffer } = {}): Buffer {
  if (plaintext.length > MAX_PLAINTEXT) throw new RangeError(`push payload over ${MAX_PLAINTEXT} bytes`);
  const { uaPublic, authSecret } = decodeKeys(keys);
  const sender: ECDH = createECDH("prime256v1");
  if (fixed.senderPrivate) sender.setPrivateKey(fixed.senderPrivate);
  else sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const salt = fixed.salt ?? randomBytes(16);
  const { cek, nonce } = derive(sender.computeSecret(uaPublic), authSecret, uaPublic, asPublic, salt);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02: the last (only) record; no padding.
  const record = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, record]);
}

/**
 * The receiving side (what a browser does), for tests and the local fake push service: `uaPrivate` is the
 * subscription's private key. Throws on any tampering.
 */
export function decryptPayload(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const record = body.subarray(21 + idLen);
  if (record.length > rs || record.length < 17) throw new Error("bad record");
  const ua = createECDH("prime256v1");
  ua.setPrivateKey(uaPrivate);
  const { cek, nonce } = derive(ua.computeSecret(asPublic), authSecret, ua.getPublicKey(), asPublic, salt);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("bad padding delimiter");
  return padded.subarray(0, end);
}
