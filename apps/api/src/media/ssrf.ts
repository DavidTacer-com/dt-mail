import { lookup } from "node:dns/promises";
import { isPublicAddress } from "@dt-mail/mail-servers";

// SSRF guard of the image proxy (TASK-030c, architecture §7.2/§7.3). The address rules live in `@dt-mail/mail-servers`
// (shared with manual mailbox servers, TASK-007b).
export { isPublicAddress, mappedIpv4 } from "@dt-mail/mail-servers";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Where and how the proxy may connect. Tests replace it (local test server, fake DNS). */
export interface FetchPolicy {
  /** Every address of a host name; the proxy refuses the host when any of them is not allowed. */
  resolve(host: string): Promise<ResolvedAddress[]>;
  isAllowedAddress(ip: string): boolean;
  /** Allowed TCP ports. */
  ports: ReadonlySet<number>;
}

export const IMAGE_FETCH_POLICY = Symbol("IMAGE_FETCH_POLICY");

export const defaultFetchPolicy: FetchPolicy = {
  async resolve(host) {
    const rows = await lookup(host, { all: true, verbatim: true });
    return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
  },
  isAllowedAddress: isPublicAddress,
  ports: new Set([80, 443, 8080, 8443]),
};
