import { Resolver } from "node:dns/promises";
import type { Database, Kysely } from "@dt-mail/db";
import { normalizeAddress, normalizeHost } from "./domain.js";
import { profilesMatching, type ServerProfile } from "./profiles.js";

export interface MxRecord {
  exchange: string;
  priority: number;
}

/** MX lookup; resolves `[]` when the domain has none. Throws an error with a DNS `code` on failure. */
export type MxLookup = (domain: string) => Promise<MxRecord[]>;

/** NODATA and NXDOMAIN mean "no MX", not a failure. */
const NO_RECORDS = new Set(["ENODATA", "ENOTFOUND"]);

/**
 * System resolver, 3 s per try, 2 tries. Only NODATA/NXDOMAIN mean "no MX"; every other failure (SERVFAIL, timeout,
 * refused) throws, so the caller says "try again" instead of offering manual settings. No implicit MX (RFC 5321
 * A-record fallback): a domain without MX records matches no profile.
 */
export function systemMxLookup(options: { timeoutMs?: number; resolveMx?: (domain: string) => Promise<MxRecord[]> } = {}): MxLookup {
  const resolveMx = options.resolveMx ?? ((d: string) => new Resolver({ timeout: options.timeoutMs ?? 3_000, tries: 2 }).resolveMx(d));
  return async (domain) => {
    try {
      return await resolveMx(domain);
    } catch (error) {
      if (NO_RECORDS.has((error as { code?: string }).code ?? "")) return [];
      throw error;
    }
  };
}

export type Resolution =
  /** `address`: local part as typed + normalized domain; sign-in uses this one string from here on. */
  | { kind: "found"; profile: ServerProfile; via: "domain" | "mx"; domain: string; address: string }
  /** No profile: the address needs manual settings (TASK-007b) or is not a mail address at all. */
  | { kind: "none"; reason: "invalid_address" | "no_profile" }
  /** DNS did not answer: try again later; do not ask for manual settings yet. */
  | { kind: "dns_error"; code: string };

/**
 * Finds the server profile for an address (ADR-012): the domain's explicit match first, then the MX hosts of the
 * domain in priority order. Only the tenant's active profiles count. Never logs the address or domain.
 */
export async function resolveServerProfile(
  db: Kysely<Database>,
  input: { tenantId: string; address: string },
  lookupMx: MxLookup = systemMxLookup(),
): Promise<Resolution> {
  const normalized = normalizeAddress(input.address);
  if (!normalized) return { kind: "none", reason: "invalid_address" };
  const { domain, address } = normalized;
  const byDomain = (await profilesMatching(db, input.tenantId, "domain", [domain])).get(domain);
  if (byDomain) return { kind: "found", profile: byDomain, via: "domain", domain, address };

  let records: MxRecord[];
  try {
    records = await lookupMx(domain);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { kind: "dns_error", code: typeof code === "string" ? code : "unknown" };
  }
  const hosts = orderedMxHosts(records);
  const byMx = await profilesMatching(db, input.tenantId, "mx", hosts);
  for (const host of hosts) {
    const profile = byMx.get(host);
    if (profile) return { kind: "found", profile, via: "mx", domain, address };
  }
  return { kind: "none", reason: "no_profile" };
}

/**
 * MX hosts by ascending priority (ties by name, so the result is deterministic), normalized; the null MX
 * (RFC 7505: exchange ".") and invalid names are dropped.
 */
export function orderedMxHosts(records: MxRecord[]): string[] {
  const hosts = [...records]
    .sort((a, b) => a.priority - b.priority || a.exchange.localeCompare(b.exchange))
    .map((r) => normalizeHost(r.exchange))
    .filter((h): h is string => h !== null);
  return [...new Set(hosts)];
}
