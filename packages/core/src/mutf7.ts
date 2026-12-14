// Modified UTF-7 for IMAP mailbox names (RFC 3501 §5.1.3), without a dependency (TASK-067). Some servers (the local
// Dovecot 2.4 among them) accept ENABLE UTF8=ACCEPT but still list and expect names in modified UTF-7; imapflow then
// leaves them encoded, so a stored path can be `Ra&AQ0-uni`. The api shows such names decoded and encodes a new name
// for such a server.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,";

function toB64(units: number[]): string {
  const bytes = units.flatMap((u) => [u >> 8, u & 0xff]);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = i + 1 >= bytes.length ? 2 : i + 2 >= bytes.length ? 3 : 4;
    for (let k = 0; k < chars; k++) out += B64[(n >> (18 - 6 * k)) & 63];
  }
  return out;
}

function fromB64(s: string): string | null {
  const bits: number[] = [];
  let buf = 0;
  let n = 0;
  for (const c of s) {
    const v = B64.indexOf(c);
    if (v < 0) return null;
    buf = (buf << 6) | v;
    n += 6;
    if (n >= 8) {
      n -= 8;
      bits.push((buf >> n) & 0xff);
    }
  }
  if (bits.length % 2) return null;
  let out = "";
  for (let i = 0; i < bits.length; i += 2) out += String.fromCharCode((bits[i]! << 8) | bits[i + 1]!);
  return out;
}

/** A name in modified UTF-7 as a server writes it: printable ASCII with at least one `&…-` shift. */
export const looksMutf7 = (name: string): boolean => /^[\x20-\x7e]*$/.test(name) && /&[A-Za-z0-9+,]*-/.test(name);

/** Decodes modified UTF-7; a string that is not valid modified UTF-7 comes back unchanged. */
export function decodeMutf7(name: string): string {
  if (!looksMutf7(name)) return name;
  let bad = false;
  const out = name.replace(/&([A-Za-z0-9+,]*)-/g, (_m, b64: string) => {
    if (!b64) return "&";
    const s = fromB64(b64);
    if (s === null) bad = true;
    return s ?? "";
  });
  return bad || out.includes("\0") ? name : out;
}

/** Encodes to modified UTF-7: `&` as `&-`, every run outside printable ASCII as `&<base64 of UTF-16BE>-`. */
export function encodeMutf7(name: string): string {
  let out = "";
  let run: number[] = [];
  const flush = () => {
    if (run.length) out += `&${toB64(run)}-`;
    run = [];
  };
  for (let i = 0; i < name.length; i++) {
    const u = name.charCodeAt(i);
    if (u >= 0x20 && u <= 0x7e) {
      flush();
      out += u === 0x26 ? "&-" : name[i];
    } else run.push(u);
  }
  flush();
  return out;
}
