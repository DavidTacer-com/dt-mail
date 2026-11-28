import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// SSRF guard (architecture §7.2/§7.3): of the image proxy (TASK-030c) and of mail servers a user typed in (TASK-007b).
// Only addresses on the public internet may be reached: everything private, loopback, link-local, multicast, reserved
// or documentation-only is refused, as are IPv6 forms that embed an IPv4 address (mapped, compatible, NAT64, 6to4,
// Teredo).

const v4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) v4.addSubnet(net, prefix, "ipv4");

const v6Global = new BlockList();
v6Global.addSubnet("2000::", 3, "ipv6"); // global unicast; everything outside it (::1, fc00::/7, fe80::/10, ff00::/8, ::/96, ::ffff:0:0/96, 64:ff9b::/96, 100::/64 …) is refused
const v6 = new BlockList();
for (const [net, prefix] of [
  ["2001::", 23], // IETF protocol assignments, incl. Teredo 2001::/32 (embeds an IPv4 address)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds an IPv4 address)
  ["3fff::", 20], // documentation (RFC 9637)
] as const) v6.addSubnet(net, prefix, "ipv6");

/** True only for a unicast address on the public internet. Never throws; anything unparsable is false. */
export function isPublicAddress(ip: string): boolean {
  if (ip.includes("%")) return false; // zone ids are link-local by definition
  const family = isIP(ip);
  if (family === 4) return !v4.check(ip, "ipv4");
  if (family !== 6) return false;
  // IPv4-mapped (::ffff:a.b.c.d): judge the IPv4 address (it is not in 2000::/3 anyway, but say why).
  const mapped = mappedIpv4(ip);
  if (mapped !== undefined) return false;
  return v6Global.check(ip, "ipv6") && !v6.check(ip, "ipv6");
}

/** The IPv4 address inside an IPv4-mapped IPv6 address, else undefined. */
export function mappedIpv4(ip: string): string | undefined {
  if (isIP(ip) !== 6) return undefined;
  let host: string;
  try {
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1); // canonical, compressed, hex form
  } catch {
    return undefined;
  }
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (!m) return undefined;
  const hi = parseInt(m[1]!, 16);
  const lo = parseInt(m[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}


/** Ports a manual server may use (TASK-007b): IMAP 993/143, SMTP 465/587/25. Nothing else is ever connected. */
export const MANUAL_PORTS = { imap: new Set([993, 143]), smtp: new Set([465, 587, 25]) } as const;

/** Resolves a host name to every address; tests replace it (no real DNS). Throws with a DNS `code` on failure. */
export type HostLookup = (host: string) => Promise<string[]>;

export const systemHostLookup: HostLookup = async (host) => (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

export type HostCheck = { ok: true; address: string } | { ok: false; issue: "not_allowed" | "unresolvable" };

/**
 * The address to connect to for a host a user typed: every address it resolves to must be public (one private answer
 * refuses the host), and the caller connects to the returned address, not to the name again, so a second DNS answer
 * (rebinding) cannot point the connection elsewhere. IP literals are refused: TLS needs a name to check.
 */
export async function checkPublicHost(host: string, lookupHost: HostLookup = systemHostLookup, allowed: (ip: string) => boolean = isPublicAddress): Promise<HostCheck> {
  if (isIP(host)) return { ok: false, issue: "not_allowed" };
  let addresses: string[];
  try {
    addresses = await lookupHost(host);
  } catch {
    return { ok: false, issue: "unresolvable" };
  }
  if (addresses.length === 0) return { ok: false, issue: "unresolvable" };
  if (!addresses.every((a) => allowed(a))) return { ok: false, issue: "not_allowed" };
  return { ok: true, address: addresses[0]! };
}
