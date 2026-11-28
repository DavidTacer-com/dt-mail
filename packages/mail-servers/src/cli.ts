#!/usr/bin/env node
import { createDb, DEFAULT_TENANT_ID } from "@dt-mail/db";
import { parseServersCommand, UsageError } from "./cli-args.js";
import { probeServerProfile, type ProbeResult } from "./probe.js";
import { PROFILE_COLUMNS, profileOf } from "./profiles.js";
import { resolveServerProfile } from "./resolve.js";

// dt-servers list | resolve <domain> | probe <name> (TASK-006), default tenant. Operator tool: prints profile hosts,
// ports and matches, the domain the operator typed and probe results; never addresses, credentials or the database's
// own connection settings.

const line = (s: string) => console.log(`dt-servers: ${s}`);
const endpoint = (e: { host: string; port: number; tls: string }) => `${e.host}:${e.port} (${e.tls})`;
const result = (label: string, r: ProbeResult) =>
  line(
    r.ok
      ? `${label} ok, tls ${r.tls ? "yes" : "no"}, capabilities ${r.capabilities.join(" ") || "-"}`
      : `${label} FAILED (${r.error!.kind}, ${r.error!.code})`,
  );

async function main(): Promise<void> {
  const command = parseServersCommand(process.argv.slice(2));
  const db = createDb({ max: 1 });
  try {
    if (command.cmd === "list") {
      const rows = await db.selectFrom("mail_servers").select([...PROFILE_COLUMNS, "status"]).where("tenant_id", "=", DEFAULT_TENANT_ID).where("kind", "=", "preconfigured").orderBy("name").execute();
      const matches = await db.selectFrom("mail_server_matches").select(["kind", "value", "mail_server_id"]).where("tenant_id", "=", DEFAULT_TENANT_ID).orderBy("value").execute();
      if (rows.length === 0) line("no profiles");
      for (const r of rows) {
        const p = profileOf(r);
        const m = matches.filter((x) => x.mail_server_id === r.id).map((x) => `${x.kind}:${x.value}`);
        line(`${p.name} [${r.status}] imap ${endpoint(p.imap)} smtp ${endpoint(p.smtp)} matches ${m.join(" ") || "-"}`);
      }
    } else if (command.cmd === "resolve") {
      const r = await resolveServerProfile(db, { tenantId: DEFAULT_TENANT_ID, address: `postmaster@${command.domain}` });
      if (r.kind === "found") line(`${r.domain} → ${r.profile.name} (by ${r.via})`);
      else if (r.kind === "none") line(`no profile (${r.reason})`);
      else {
        line(`dns lookup failed (${r.code})`);
        process.exitCode = 1;
      }
    } else {
      const row = await db.selectFrom("mail_servers").select([...PROFILE_COLUMNS]).where("tenant_id", "=", DEFAULT_TENANT_ID).where("kind", "=", "preconfigured").where("name", "=", command.name).executeTakeFirst();
      if (!row) throw new UsageError(`no profile named ${command.name}`);
      const p = profileOf(row);
      const r = await probeServerProfile(p);
      result(`imap ${endpoint(p.imap)}`, r.imap);
      result(`smtp ${endpoint(p.smtp)}`, r.smtp);
      if (!r.imap.ok || !r.smtp.ok) process.exitCode = 1;
    }
  } finally {
    await db.destroy();
  }
}

function describe(error: unknown): string {
  if (error instanceof UsageError || (error instanceof Error && error.name === "DbConfigError")) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  return `failed (${typeof code === "string" ? code : error instanceof Error ? error.name : "error"})`;
}

main().catch((error: unknown) => {
  console.error(`dt-servers: ${describe(error)}`);
  process.exitCode = 1;
});
