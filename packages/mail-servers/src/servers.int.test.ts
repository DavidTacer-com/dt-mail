import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { connect } from "node:tls";
import { DATAVALLIS_SERVER_ID, DEFAULT_TENANT_ID, migrateToLatest, type Database, type Kysely } from "@dt-mail/db";
import { createTestDatabase, pgCode, type TestDatabase } from "@dt-mail/db/test-util";
import { mailEnv } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeImap, probeServerProfile, probeSmtp } from "./probe.js";
import { getServerProfile } from "./profiles.js";
import { resolveServerProfile, type MxLookup, type MxRecord } from "./resolve.js";

let t: TestDatabase;
let otherTenant: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  otherTenant = (await t.db.insertInto("tenants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow()).id;
});
afterAll(async () => {
  await t.drop();
});

async function addProfile(db: Kysely<Database>, tenantId: string, name: string, matches: { kind: "domain" | "mx"; value: string }[], status: "active" | "disabled" = "active", kind: "preconfigured" | "manual" = "preconfigured") {
  const { id } = await db
    .insertInto("mail_servers")
    .values({ tenant_id: tenantId, name, kind, imap_host: `imap.${name}`, imap_port: 993, imap_tls: "implicit", smtp_host: `smtp.${name}`, smtp_port: 465, smtp_tls: "implicit", status })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const m of matches) await db.insertInto("mail_server_matches").values({ tenant_id: tenantId, mail_server_id: id, ...m }).execute();
  return id;
}

/** Fake DNS: MX records per domain; a domain mapped to an Error code throws it. */
const dns = (table: Record<string, MxRecord[] | string>): MxLookup & { asked: string[] } => {
  const asked: string[] = [];
  const fn = async (domain: string) => {
    asked.push(domain);
    const v = table[domain];
    if (typeof v === "string") throw Object.assign(new Error("dns"), { code: v });
    return v ?? [];
  };
  return Object.assign(fn, { asked });
};

describe("seed", () => {
  it("mail.datavallis.com: IMAP 993 and SMTP 465 with TLS, matched by MX host only", async () => {
    expect(await getServerProfile(t.db, { id: DATAVALLIS_SERVER_ID, tenantId: DEFAULT_TENANT_ID })).toEqual({
      id: DATAVALLIS_SERVER_ID,
      tenantId: DEFAULT_TENANT_ID,
      name: "mail.datavallis.com",
      kind: "preconfigured",
      imap: { host: "mail.datavallis.com", port: 993, tls: "implicit" },
      smtp: { host: "mail.datavallis.com", port: 465, tls: "implicit" },
    });
    expect(await t.db.selectFrom("mail_server_matches").select(["kind", "value"]).where("mail_server_id", "=", DATAVALLIS_SERVER_ID).execute()).toEqual([
      { kind: "mx", value: "mail.datavallis.com" },
    ]);
  });
});

describe("resolveServerProfile", () => {
  const T = DEFAULT_TENANT_ID;

  it("a fixture domain resolves by its explicit domain match, without a DNS lookup", async () => {
    const id = await addProfile(t.db, T, "listed.test", [{ kind: "domain", value: "listed.example" }]);
    const lookup = dns({});
    const r = await resolveServerProfile(t.db, { tenantId: T, address: "Ana@LISTED.example" }, lookup);
    expect(r).toMatchObject({ kind: "found", via: "domain", domain: "listed.example", address: "Ana@listed.example", profile: { id } });
    expect(lookup.asked).toEqual([]);
  });

  it("a fixture domain resolves by MX to the seeded profile (lowest priority first, case and trailing dot ignored)", async () => {
    const lookup = dns({ "hosted.example": [{ exchange: "backup.elsewhere.example", priority: 20 }, { exchange: "MAIL.datavallis.com.", priority: 10 }] });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@hosted.example" }, lookup)).toMatchObject({
      kind: "found",
      via: "mx",
      profile: { id: DATAVALLIS_SERVER_ID, name: "mail.datavallis.com" },
    });
  });

  it("with two matching MX hosts the lower priority wins", async () => {
    const other = await addProfile(t.db, T, "second.test", [{ kind: "mx", value: "mx.second.example" }]);
    const lookup = dns({ "two.example": [{ exchange: "mail.datavallis.com", priority: 20 }, { exchange: "mx.second.example", priority: 5 }] });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@two.example" }, lookup)).toMatchObject({ kind: "found", profile: { id: other } });
  });

  it("the explicit domain wins over MX", async () => {
    const id = await addProfile(t.db, T, "both.test", [{ kind: "domain", value: "both.example" }]);
    const lookup = dns({ "both.example": [{ exchange: "mail.datavallis.com", priority: 10 }] });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@both.example" }, lookup)).toMatchObject({ via: "domain", profile: { id } });
  });

  it("an unknown domain resolves to none: no MX, foreign MX, null MX", async () => {
    const lookup = dns({ "foreign.example": [{ exchange: "aspmx.l.google.com", priority: 1 }], "nullmx.example": [{ exchange: ".", priority: 0 }] });
    for (const address of ["a@nomx.example", "a@foreign.example", "a@nullmx.example"]) {
      expect(await resolveServerProfile(t.db, { tenantId: T, address }, lookup), address).toEqual({ kind: "none", reason: "no_profile" });
    }
  });

  it("an invalid address resolves to none without a lookup; a DNS failure is reported as dns_error", async () => {
    const lookup = dns({ "broken.example": "ETIMEOUT" });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "not-an-address" }, lookup)).toEqual({ kind: "none", reason: "invalid_address" });
    expect(lookup.asked).toEqual([]);
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@broken.example" }, lookup)).toEqual({ kind: "dns_error", code: "ETIMEOUT" });
  });

  it("only the tenant's own active profiles count", async () => {
    await addProfile(t.db, otherTenant, "foreign-tenant.test", [{ kind: "domain", value: "tenant-b.example" }]);
    await addProfile(t.db, T, "disabled.test", [{ kind: "domain", value: "disabled.example" }], "disabled");
    const lookup = dns({});
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@tenant-b.example" }, lookup)).toEqual({ kind: "none", reason: "no_profile" });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@disabled.example" }, lookup)).toEqual({ kind: "none", reason: "no_profile" });
    // The seeded profile belongs to the default tenant only.
    const viaMx = dns({ "hosted.example": [{ exchange: "mail.datavallis.com", priority: 10 }] });
    expect(await resolveServerProfile(t.db, { tenantId: otherTenant, address: "a@hosted.example" }, viaMx)).toEqual({ kind: "none", reason: "no_profile" });
    expect(await getServerProfile(t.db, { id: DATAVALLIS_SERVER_ID, tenantId: otherTenant })).toBeUndefined();
  });

  it("a manual server (TASK-007b) never answers for a domain or MX host, even with a match row", async () => {
    const id = await addProfile(t.db, T, "manual.test", [{ kind: "domain", value: "squat.example" }, { kind: "mx", value: "mx.squat.example" }], "active", "manual");
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@squat.example" }, dns({}))).toEqual({ kind: "none", reason: "no_profile" });
    expect(await resolveServerProfile(t.db, { tenantId: T, address: "a@other-squat.example" }, dns({ "other-squat.example": [{ exchange: "mx.squat.example", priority: 1 }] }))).toEqual({ kind: "none", reason: "no_profile" });
    // Still readable by id: the worker connects its mailbox through it.
    expect(await getServerProfile(t.db, { id, tenantId: T })).toMatchObject({ id, kind: "manual" });
  });
});

describe("mail_servers constraints", () => {
  it("one profile per domain or MX host, lower-case host names, valid ports and TLS modes", async () => {
    const id = await addProfile(t.db, DEFAULT_TENANT_ID, "constraints.test", []);
    const match = (value: string, kind: "domain" | "mx" = "domain") =>
      t.db.insertInto("mail_server_matches").values({ tenant_id: DEFAULT_TENANT_ID, kind, value, mail_server_id: id }).execute();
    expect(await pgCode(match("mail.datavallis.com", "mx"))).toBe("23505");
    expect(await pgCode(match("Upper.example"))).toBe("23514");
    expect(await pgCode(match("bad_host.example"))).toBe("23514");
    expect(await pgCode(match("localhost"))).toBe("23514");
    expect(await pgCode(match("10.0.0.1"))).toBe("23514");
    await match("mail.datavallis.com"); // same value as a domain is another kind: allowed
    const server = (over: Record<string, unknown>) =>
      t.db.insertInto("mail_servers").values({ tenant_id: DEFAULT_TENANT_ID, name: `c-${Math.random()}`, imap_host: "a.example", imap_port: 993, imap_tls: "implicit", smtp_host: "a.example", smtp_port: 465, smtp_tls: "implicit", ...over }).execute();
    expect(await pgCode(server({ imap_port: 0 }))).toBe("23514");
    expect(await pgCode(server({ smtp_port: 65536 }))).toBe("23514");
    expect(await pgCode(server({ imap_tls: "ssl" }))).toBe("23514");
    expect(await pgCode(server({ imap_host: "A.example" }))).toBe("23514");
    expect(await pgCode(server({ name: "mail.datavallis.com" }))).toBe("23505");
    // A match cannot point at another tenant's profile.
    expect(await pgCode(t.db.insertInto("mail_server_matches").values({ tenant_id: otherTenant, kind: "domain", value: "x.example", mail_server_id: id }).execute())).toBe("23503");
  });
});

/** The local Dovecot's self-signed certificate (CN and SAN `localhost`), to test the TLS paths with real checks. */
async function localCa(): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect({ host: mailEnv.host, port: 1993, rejectUnauthorized: false }, () => {
      const der = s.getPeerCertificate().raw;
      s.end();
      resolve(`-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`);
    });
    s.on("error", reject);
  });
}

describe("connection probe (local Dovecot; never a real server)", () => {
  const opts = { timeoutMs: 5_000, production: false };

  it("IMAP and SMTP with TLS when the certificate is trusted and the host name matches", async () => {
    const ca = await localCa();
    const imap = await probeImap({ host: "localhost", port: 1993, tls: "implicit" }, { ...opts, ca });
    expect(imap).toMatchObject({ ok: true, tls: true });
    expect(imap.capabilities).toContain("IMAP4REV1");
    expect(await probeImap({ host: "localhost", port: mailEnv.imapPort, tls: "starttls" }, { ...opts, ca })).toMatchObject({ ok: true, tls: true });
    const smtp = await probeSmtp({ host: "localhost", port: mailEnv.submissionPort, tls: "starttls" }, { ...opts, ca });
    expect(smtp).toMatchObject({ ok: true, tls: true });
    expect(smtp.capabilities.length).toBeGreaterThan(0);
    expect(smtp.capabilities.some((c) => c.startsWith("AUTH="))).toBe(true);
  });

  it("fails as tls on an untrusted certificate and on a host name the certificate does not name", async () => {
    expect(await probeImap({ host: "localhost", port: 1993, tls: "implicit" }, opts)).toMatchObject({ ok: false, error: { kind: "tls", code: "DEPTH_ZERO_SELF_SIGNED_CERT" } });
    const ca = await localCa();
    expect(await probeImap({ host: mailEnv.host, port: 1993, tls: "implicit" }, { ...opts, ca })).toMatchObject({ ok: false, error: { kind: "tls", code: "ERR_TLS_CERT_ALTNAME_INVALID" } });
    expect(await probeSmtp({ host: mailEnv.host, port: mailEnv.submissionPort, tls: "starttls" }, { ...opts, ca })).toMatchObject({ ok: false, error: { kind: "tls", code: "ERR_TLS_CERT_ALTNAME_INVALID" } });
  });

  it("plain text works only outside production; closed ports and wrong protocols fail with their class", async () => {
    expect(await probeImap({ host: mailEnv.host, port: mailEnv.imapPort, tls: "none" }, opts)).toMatchObject({ ok: true, tls: false });
    expect(await probeSmtp({ host: mailEnv.host, port: mailEnv.submissionPort, tls: "none" }, opts)).toMatchObject({ ok: true, tls: false });
    const prod = { ...opts, production: true };
    expect(await probeImap({ host: mailEnv.host, port: mailEnv.imapPort, tls: "none" }, prod)).toEqual({ ok: false, tls: false, capabilities: [], error: { kind: "refused_plaintext", code: "TLS_NONE" } });
    expect(await probeSmtp({ host: mailEnv.host, port: mailEnv.submissionPort, tls: "none" }, prod)).toMatchObject({ error: { kind: "refused_plaintext" } });
    expect(await probeImap({ host: mailEnv.host, port: 1, tls: "implicit" }, opts)).toMatchObject({ ok: false, error: { kind: "network", code: "ECONNREFUSED" } });
    expect(await probeSmtp({ host: mailEnv.host, port: 1, tls: "implicit" }, opts)).toMatchObject({ ok: false, error: { kind: "network", code: "ECONNREFUSED" } });
    expect(await probeSmtp({ host: mailEnv.host, port: mailEnv.imapPort, tls: "none" }, opts)).toMatchObject({ ok: false, error: { kind: "protocol" } });
  });

  it("probeServerProfile runs both", async () => {
    const ca = await localCa();
    const r = await probeServerProfile(
      { id: "x", tenantId: "t", name: "local", kind: "preconfigured", imap: { host: "localhost", port: 1993, tls: "implicit" }, smtp: { host: "localhost", port: mailEnv.submissionPort, tls: "starttls" } },
      { ...opts, ca },
    );
    expect([r.imap.ok, r.smtp.ok]).toEqual([true, true]);
  });
});

/** A local TCP server that speaks a fixed script: tests of failure modes a real server rarely shows. */
async function fakeServer(onConnection: (socket: import("node:net").Socket) => void): Promise<{ port: number; server: Server }> {
  const server = createServer(onConnection);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as { port: number }).port, server };
}
const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));

describe("connection probe failure modes (fake local servers)", () => {
  const opts = { timeoutMs: 3_000, production: false };

  it("an SMTP server that closes before its greeting fails (it was reported ok)", async () => {
    const { port, server } = await fakeServer((s) => s.destroy());
    try {
      for (const tls of ["none", "starttls"] as const) {
        expect(await probeSmtp({ host: "127.0.0.1", port, tls }, opts), tls).toMatchObject({ ok: false, error: { kind: "network" } });
      }
    } finally {
      await close(server);
    }
  });

  it("a server without STARTTLS fails a starttls profile as tls (downgrade refused), IMAP and SMTP", async () => {
    const imap = await fakeServer((s) => {
      s.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n");
      s.on("data", (d) => {
        const tag = d.toString().split(" ")[0];
        if (/CAPABILITY/i.test(d.toString())) s.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`);
        else s.write(`${tag} BAD no\r\n`);
      });
    });
    const smtp = await fakeServer((s) => {
      s.write("220 fake ESMTP\r\n");
      s.on("data", (d) => {
        if (/^EHLO/i.test(d.toString())) s.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (/^QUIT/i.test(d.toString())) s.end("221 bye\r\n");
        else s.write("502 no\r\n");
      });
    });
    try {
      expect(await probeImap({ host: "127.0.0.1", port: imap.port, tls: "starttls" }, opts)).toEqual({
        ok: false,
        tls: false,
        capabilities: [],
        error: { kind: "tls", code: "STARTTLS_UNAVAILABLE" },
      });
      expect(await probeSmtp({ host: "127.0.0.1", port: smtp.port, tls: "starttls" }, opts)).toMatchObject({ ok: false, error: { kind: "tls", code: "ETLS" } });
      // The same servers are fine for a plain profile, and report AUTH mechanisms.
      expect(await probeSmtp({ host: "127.0.0.1", port: smtp.port, tls: "none" }, opts)).toEqual({ ok: true, tls: false, capabilities: ["AUTH=PLAIN"] });
    } finally {
      await close(imap.server);
      await close(smtp.server);
    }
  });

  it("an IMAP client on the SMTP port fails", async () => {
    const r = await probeImap({ host: mailEnv.host, port: mailEnv.submissionPort, tls: "none" }, opts);
    expect(r.ok).toBe(false);
  });
});

describe("dt-servers CLI", () => {
  const run = (args: string[]) => {
    const r = spawnSync("pnpm", ["--silent", "--filter", "@dt-mail/mail-servers", "run", "servers", ...args], { env: { ...process.env, ...t.env }, encoding: "utf8" });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("lists profiles with their matches and reports usage errors", () => {
    const list = run(["list"]);
    expect(list.code).toBe(0);
    expect(list.out).toContain("dt-servers: mail.datavallis.com [active] imap mail.datavallis.com:993 (implicit) smtp mail.datavallis.com:465 (implicit) matches mx:mail.datavallis.com\n");
    expect(run(["probe", "no-such-profile"])).toEqual({ code: 1, out: "dt-servers: no profile named no-such-profile\n" });
    expect(run(["drop"])).toEqual({ code: 1, out: "dt-servers: usage: dt-servers list | resolve <domain> | probe <profile name>\n" });
  });

  it("resolve by an explicit domain needs no DNS", async () => {
    await addProfile(t.db, DEFAULT_TENANT_ID, "cli.test", [{ kind: "domain", value: "cli.example" }]);
    expect(run(["resolve", "CLI.example"])).toEqual({ code: 0, out: "dt-servers: cli.example → cli.test (by domain)\n" });
    expect(run(["resolve", "not a domain"])).toEqual({ code: 0, out: "dt-servers: no profile (invalid_address)\n" });
  });
});
