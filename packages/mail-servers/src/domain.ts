import { domainToASCII, domainToUnicode } from "node:url";

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Lower-case ASCII host name (IDN → punycode, trailing dot removed), or null when it is not a valid host name.
 * Rejected instead of silently rewritten: input that UTS-46 would change beyond case and IDN encoding (zero-width or
 * soft-hyphen characters, full-width dots and letters), IPv4-like names (all-digit last label, `0x7f.1`), and
 * single-label names.
 */
export function normalizeHost(host: string): string | null {
  const input = host.trim().replace(/\.$/, "").normalize("NFC").toLowerCase();
  if (input === "" || input.length > 253) return null;
  const ascii = domainToASCII(input);
  if (!ascii || ascii.length > 253) return null;
  // Round trip: the Unicode form of the result must be exactly what was typed (lower case, NFC).
  if (domainToUnicode(ascii) !== input) return null;
  const labels = ascii.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  if (/^[0-9]+$/.test(labels.at(-1)!)) return null;
  return ascii;
}

/** RFC 5321 limits: 64 octets local part, 254 for the whole path. */
const MAX_LOCAL = 64;
const MAX_ADDRESS = 254;

/**
 * `{ local, domain, address }` with the local part as typed (case kept: it is the server's business) and the domain
 * normalized; null when it is not a usable address. Never logged: an address is personal data.
 */
export function normalizeAddress(raw: string): { local: string; domain: string; address: string } | null {
  const value = raw.trim();
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return null;
  const local = value.slice(0, at);
  if (Buffer.byteLength(local) > MAX_LOCAL || [...local].some((ch) => ch.trim() === "" || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return null;
  const domain = normalizeHost(value.slice(at + 1));
  if (!domain) return null;
  const address = `${local}@${domain}`;
  return Buffer.byteLength(address) > MAX_ADDRESS ? null : { local, domain, address };
}

/** Domain part of an e-mail address, normalized, or null. */
export function domainOfAddress(address: string): string | null {
  return normalizeAddress(address)?.domain ?? null;
}
