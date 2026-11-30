/** base64url without padding (RFC 7515 §2), as Web Push and VAPID use it. */
export const b64url = (data: Buffer | Uint8Array): string => Buffer.from(data).toString("base64url");

/** Strict decode: only the base64url alphabet, padding tolerated (some browsers send it). */
export function fromB64url(text: string): Buffer {
  const clean = text.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(clean)) throw new Error("not base64url");
  return Buffer.from(clean, "base64url");
}
