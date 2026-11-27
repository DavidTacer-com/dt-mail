import { ImapFlow } from "imapflow";
import SMTPConnection from "nodemailer/lib/smtp-connection/index.js";
import type { TlsMode } from "@dt-mail/db";
import type { Endpoint, ServerProfile } from "./profiles.js";

// Connection test of a profile (TASK-006): reach IMAP and SMTP, complete TLS with certificate and host name checks,
// read the capabilities. No login and no mail: the probe never sends credentials.

export type ProbeFailure = "network" | "tls" | "protocol" | "refused_plaintext";

export interface ProbeResult {
  ok: boolean;
  /** TLS was in use when the probe finished (implicit, or after STARTTLS). */
  tls: boolean;
  /** IMAP: CAPABILITY atoms after TLS; SMTP: EHLO extensions. Upper case, sorted. */
  capabilities: string[];
  error?: { kind: ProbeFailure; code: string };
}

export interface ProbeOptions {
  timeoutMs?: number;
  /** `NODE_ENV=production` by default: plain-text profiles (`tls: none`) are refused, never connected. */
  production?: boolean;
  /** Extra trusted CA (PEM), for the local test server's self-signed certificate. Host names are still checked. */
  ca?: string;
}

/** Node, imapflow and nodemailer codes → failure class. nodemailer keeps the Node code in `originalCode`. */
export function classify(error: unknown): { kind: ProbeFailure; code: string } {
  const e = (error ?? {}) as { code?: unknown; originalCode?: unknown; tlsFailed?: unknown };
  // imapflow marks a missing or failed STARTTLS (also PREAUTH on a starttls profile) with tlsFailed and no code.
  if (e.tlsFailed === true && typeof e.code !== "string") return { kind: "tls", code: "STARTTLS_UNAVAILABLE" };
  const raw = typeof e.originalCode === "string" ? e.originalCode : typeof e.code === "string" ? e.code : "UNKNOWN";
  if (/^ERR_(TLS|SSL)_|CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|^ETLS$/.test(raw)) return { kind: "tls", code: raw };
  if (raw === "EPROTOCOL" || raw === "EENVELOPE") return { kind: "protocol", code: raw };
  if (/^E[A-Z]+$/.test(raw) || /TIMEOUT|^NoConnection$/i.test(raw)) return { kind: "network", code: raw };
  return { kind: "protocol", code: raw };
}

const refused = (tls: TlsMode, production: boolean): ProbeResult | undefined =>
  tls === "none" && production ? { ok: false, tls: false, capabilities: [], error: { kind: "refused_plaintext", code: "TLS_NONE" } } : undefined;

export async function probeImap(endpoint: Endpoint, options: ProbeOptions = {}): Promise<ProbeResult> {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const blocked = refused(endpoint.tls, production);
  if (blocked) return blocked;
  const timeout = options.timeoutMs ?? 10_000;
  const client = new ImapFlow({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.tls === "implicit",
    ...(endpoint.tls === "implicit" ? {} : { doSTARTTLS: endpoint.tls === "starttls" }),
    logger: false,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    ...(options.ca ? { tls: { ca: options.ca } } : {}),
  });
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch (error) {
    // Without credentials imapflow stops right before LOGIN with `authenticationFailed` ("Please configure the
    // login"): greeting, STARTTLS and CAPABILITY have succeeded by then, which is what the probe checks.
    if (!(error as { authenticationFailed?: boolean }).authenticationFailed || client.capabilities.size === 0) {
      client.close();
      return { ok: false, tls: false, capabilities: [], error: classify(error) };
    }
  }
  const capabilities = [...client.capabilities.keys()].map((c) => c.toUpperCase()).sort();
  const tls = Boolean((client as unknown as { secureConnection?: boolean }).secureConnection);
  client.close();
  return { ok: true, tls, capabilities };
}

export async function probeSmtp(endpoint: Endpoint, options: ProbeOptions = {}): Promise<ProbeResult> {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const blocked = refused(endpoint.tls, production);
  if (blocked) return blocked;
  const timeout = options.timeoutMs ?? 10_000;
  const conn = new SMTPConnection({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.tls === "implicit",
    requireTLS: endpoint.tls === "starttls",
    ignoreTLS: endpoint.tls === "none",
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    logger: false,
    ...(options.ca ? { tls: { ca: options.ca } } : {}),
  });
  try {
    await new Promise<void>((resolve, reject) => {
      conn.once("error", reject);
      // A server that closes before its greeting arrives here as an error argument, not as an "error" event.
      conn.connect((err?: Error) => (err ? reject(err) : resolve()));
    });
    // connect() has sent EHLO (and STARTTLS unless ignoreTLS). nodemailer keeps the parsed EHLO keywords it knows
    // (SIZE, 8BITMIME, PIPELINING, …) and the AUTH mechanisms in private fields; a rename empties them (test).
    const c = conn as unknown as { secure?: boolean; _supportedExtensions?: string[]; _supportedAuth?: string[] };
    const capabilities = [...(c._supportedExtensions ?? []), ...(c._supportedAuth ?? []).map((m) => `AUTH=${m}`)];
    return { ok: true, tls: Boolean(c.secure), capabilities: capabilities.map((x) => x.toUpperCase()).sort() };
  } catch (error) {
    return { ok: false, tls: false, capabilities: [], error: classify(error) };
  } finally {
    try {
      conn.quit();
    } catch {
      conn.close();
    }
  }
}

export async function probeServerProfile(profile: ServerProfile, options: ProbeOptions = {}): Promise<{ imap: ProbeResult; smtp: ProbeResult }> {
  const [imap, smtp] = await Promise.all([probeImap(profile.imap, options), probeSmtp(profile.smtp, options)]);
  return { imap, smtp };
}
