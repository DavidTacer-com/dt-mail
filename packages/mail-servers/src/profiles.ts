import type { Database, Kysely, MailServerKind, MailServerMatchKind, TlsMode } from "@dt-mail/db";
import { checkPublicHost, isPublicAddress, MANUAL_PORTS, type HostLookup, systemHostLookup } from "./address-guard.js";

export interface Endpoint {
  /** Host name, or for a pinned manual server the checked IP address (then `servername` holds the name). */
  host: string;
  port: number;
  tls: TlsMode;
  /** TLS server name (SNI and certificate check) when `host` is a pinned address. */
  servername?: string;
}

/** A server profile: preconfigured by the admin (ADR-012), or typed by a user for one mailbox (`manual`). No secret. */
export interface ServerProfile {
  id: string;
  tenantId: string;
  name: string;
  kind: MailServerKind;
  imap: Endpoint;
  smtp: Endpoint;
}

type Row = Pick<
  Database["mail_servers"],
  "tenant_id" | "name" | "imap_host" | "imap_port" | "imap_tls" | "smtp_host" | "smtp_port" | "smtp_tls"
> & { id: string; kind: MailServerKind };

export const profileOf = (r: Row): ServerProfile => ({
  id: r.id,
  tenantId: r.tenant_id,
  name: r.name,
  kind: r.kind,
  imap: { host: r.imap_host, port: r.imap_port, tls: r.imap_tls },
  smtp: { host: r.smtp_host, port: r.smtp_port, tls: r.smtp_tls },
});

export const PROFILE_COLUMNS = ["id", "tenant_id", "name", "kind", "imap_host", "imap_port", "imap_tls", "smtp_host", "smtp_port", "smtp_tls"] as const;

/** Why a manual profile may not be connected now. */
export class ServerNotAllowedError extends Error {
  override name = "ServerNotAllowedError";
  constructor(
    readonly endpoint: "imap" | "smtp",
    readonly issue: "not_allowed" | "unresolvable",
  ) {
    super(`${endpoint} server ${issue}`);
  }
}

export interface PinOptions {
  lookup?: HostLookup;
  allowed?: (ip: string) => boolean;
}

/**
 * The profile as it may be connected. Preconfigured profiles are the admin's and stay as they are. A manual profile
 * (TASK-007b) is checked on every use: ports from `MANUAL_PORTS`, TLS required, every address of each host public;
 * the endpoints then name the checked address with the host as `servername`, so the connection goes where the check
 * looked (no DNS rebinding between check and connect). Throws `ServerNotAllowedError`.
 */
export async function pinProfile(profile: ServerProfile, options: PinOptions = {}): Promise<ServerProfile> {
  if (profile.kind !== "manual") return profile;
  const pin = async (which: "imap" | "smtp"): Promise<Endpoint> => {
    const e = profile[which];
    if (!MANUAL_PORTS[which].has(e.port) || e.tls === "none") throw new ServerNotAllowedError(which, "not_allowed");
    const r = await checkPublicHost(e.host, options.lookup ?? systemHostLookup, options.allowed ?? isPublicAddress);
    if (!r.ok) throw new ServerNotAllowedError(which, r.issue);
    return { host: r.address, port: e.port, tls: e.tls, servername: e.host };
  };
  return { ...profile, imap: await pin("imap"), smtp: await pin("smtp") };
}

/** Active profiles whose match of `kind` is one of `values`, keyed by value. */
export async function profilesMatching(
  db: Kysely<Database>,
  tenantId: string,
  kind: MailServerMatchKind,
  values: string[],
): Promise<Map<string, ServerProfile>> {
  if (values.length === 0) return new Map();
  const rows = await db
    .selectFrom("mail_server_matches as m")
    .innerJoin("mail_servers as s", (j) => j.onRef("s.id", "=", "m.mail_server_id").onRef("s.tenant_id", "=", "m.tenant_id"))
    .select(["m.value", "s.id", "s.tenant_id", "s.name", "s.kind", "s.imap_host", "s.imap_port", "s.imap_tls", "s.smtp_host", "s.smtp_port", "s.smtp_tls"])
    .where("m.tenant_id", "=", tenantId)
    .where("m.kind", "=", kind)
    .where("m.value", "in", values)
    .where("s.status", "=", "active")
    // A manual server never answers for a domain, even if a match row pointed at it.
    .where("s.kind", "=", "preconfigured")
    .execute();
  return new Map(rows.map((r) => [r.value, profileOf(r)]));
}

/** An active profile of the tenant by id, or undefined. */
export async function getServerProfile(db: Kysely<Database>, ref: { id: string; tenantId: string }): Promise<ServerProfile | undefined> {
  const row = await db
    .selectFrom("mail_servers")
    .select([...PROFILE_COLUMNS])
    .where("id", "=", ref.id)
    .where("tenant_id", "=", ref.tenantId)
    .where("status", "=", "active")
    .executeTakeFirst();
  return row ? profileOf(row) : undefined;
}
