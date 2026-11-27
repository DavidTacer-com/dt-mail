import { domainToASCII } from "node:url";

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lower-case ASCII host name (IDN → punycode, trailing dot removed), or null when it is not a valid host name. */
export function normalizeHost(host: string): string | null {
  const trimmed = host.trim().replace(/\.$/, "");
  if (trimmed === "" || trimmed.length > 253) return null;
  const ascii = domainToASCII(trimmed.toLowerCase());
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split(".");
  // At least two labels: an address domain is never a bare host such as "localhost".
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  return ascii;
}

/** Domain part of an e-mail address, normalized, or null. Never logged: an address is personal data. */
export function domainOfAddress(address: string): string | null {
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1 || address.length > 320) return null;
  return normalizeHost(address.slice(at + 1));
}
