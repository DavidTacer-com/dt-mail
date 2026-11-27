import type { Database, Kysely, MailServerMatchKind, TlsMode } from "@dt-mail/db";

export interface Endpoint {
  host: string;
  port: number;
  tls: TlsMode;
}

/** A preconfigured server (ADR-012). Holds no secret. */
export interface ServerProfile {
  id: string;
  tenantId: string;
  name: string;
  imap: Endpoint;
  smtp: Endpoint;
}

type Row = Pick<
  Database["mail_servers"],
  "tenant_id" | "name" | "imap_host" | "imap_port" | "imap_tls" | "smtp_host" | "smtp_port" | "smtp_tls"
> & { id: string };

export const profileOf = (r: Row): ServerProfile => ({
  id: r.id,
  tenantId: r.tenant_id,
  name: r.name,
  imap: { host: r.imap_host, port: r.imap_port, tls: r.imap_tls },
  smtp: { host: r.smtp_host, port: r.smtp_port, tls: r.smtp_tls },
});

export const PROFILE_COLUMNS = ["id", "tenant_id", "name", "imap_host", "imap_port", "imap_tls", "smtp_host", "smtp_port", "smtp_tls"] as const;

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
    .select(["m.value", "s.id", "s.tenant_id", "s.name", "s.imap_host", "s.imap_port", "s.imap_tls", "s.smtp_host", "s.smtp_port", "s.smtp_tls"])
    .where("m.tenant_id", "=", tenantId)
    .where("m.kind", "=", kind)
    .where("m.value", "in", values)
    .where("s.status", "=", "active")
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
