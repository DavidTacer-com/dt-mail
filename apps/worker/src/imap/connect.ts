import { ImapFlow } from "imapflow";
import type { MailboxAccount } from "../mailbox/account.js";

/** Why a connection failed, without any server text (it can echo the user name). */
export type ImapFailureKind = "auth" | "network" | "tls" | "protocol";

export class ImapConnectError extends Error {
  constructor(
    readonly kind: ImapFailureKind,
    /** Node/imapflow error code (`ECONNREFUSED`, `AUTHENTICATIONFAILED`, ...) when one exists. */
    readonly code: string | undefined,
  ) {
    // No `cause`: imapflow errors carry the server response and the executed command, which can echo the user name
    // (DEVELOPMENT-RULES §17). Only kind and code leave this module.
    super(`IMAP connection failed (${kind}${code ? `, ${code}` : ""})`);
    this.name = "ImapConnectError";
  }
}

export interface ConnectOptions {
  /** Connection and greeting timeout in ms (default 15 s). */
  timeoutMs?: number;
  /** Inactivity timeout of an open connection in ms (default 60 s). */
  socketTimeoutMs?: number;
  /** ENABLE QRESYNC when offered (default true); false models a server without it (tests). */
  qresync?: boolean;
}

/** Opens an authenticated IMAP session. imapflow's own logger stays off: it would log mail data. */
export async function connectMailbox(account: MailboxAccount, options: ConnectOptions = {}): Promise<ImapFlow> {
  const timeout = options.timeoutMs ?? 15_000;
  const client = new ImapFlow({
    host: account.imap.host,
    port: account.imap.port,
    secure: account.imap.tls === "implicit",
    // `starttls`: refuse a server that does not offer STARTTLS; `none`: plain text (local Dovecot only).
    ...(account.imap.tls === "implicit" ? {} : { doSTARTTLS: account.imap.tls === "starttls" }),
    // A manual server is connected by its checked address; the certificate is still checked against its name.
    ...(account.imap.servername ? { servername: account.imap.servername } : {}),
    auth: { user: account.username, pass: account.password },
    logger: false,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    // A server that stops answering mid-command fails the run after this, not after imapflow's 5-minute default.
    socketTimeout: options.socketTimeoutMs ?? 60_000,
    // QRESYNC (RFC 7162) when the server offers it: a folder opened with its last HIGHESTMODSEQ reports the UIDs
    // expunged since then (VANISHED), so the incremental sync needs no full UID list (TASK-012).
    qresync: options.qresync ?? true,
  });
  // Without a handler an `error` event (socket reset after connect) would crash the worker; the failed command
  // still rejects, so the caller sees the error.
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch (error) {
    client.close();
    throw classifyConnectError(error);
  }
  return client;
}

/** imapflow's own codes for an unreachable or silent server (besides Node errno codes such as ECONNREFUSED). */
const NETWORK_CODES = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "NoConnection", "ETIMEOUT"]);

/**
 * `auth`: imapflow sets `authenticationFailed` on any NO to the login, so a transient `NO [UNAVAILABLE]` is also
 * `auth`; the code (`UNAVAILABLE` vs `AUTHENTICATIONFAILED`) tells them apart. `tls`: certificate or TLS handshake
 * failure (not retried blindly: wrong server or interception).
 */
export function classifyConnectError(error: unknown): ImapConnectError {
  const e = (error ?? {}) as { authenticationFailed?: boolean; code?: unknown; serverResponseCode?: unknown };
  const code = typeof e.code === "string" ? e.code : typeof e.serverResponseCode === "string" ? e.serverResponseCode : undefined;
  if (e.authenticationFailed) return new ImapConnectError("auth", code ?? "AUTHENTICATIONFAILED");
  if (code && (/^ERR_(TLS|SSL)_/.test(code) || /CERT/.test(code))) return new ImapConnectError("tls", code);
  if (code && (/^E[A-Z]+$/.test(code) || NETWORK_CODES.has(code))) return new ImapConnectError("network", code);
  return new ImapConnectError("protocol", code);
}

/**
 * A NO to LOGIN that means "this password is wrong" (RFC 5530 `AUTHENTICATIONFAILED` / `AUTHORIZATIONFAILED`, or no
 * code at all). Everything else (`UNAVAILABLE`, `LIMIT` for too many connections, `INUSE`, …) is temporary: pausing the
 * mailbox for it would wrongly ask the user to sign in again (TASK-012-2 review: one IDLE connection more per mailbox
 * makes connection limits likelier).
 */
export function isRefusedPassword(error: unknown): boolean {
  return error instanceof ImapConnectError && error.kind === "auth" && (error.code === "AUTHENTICATIONFAILED" || error.code === "AUTHORIZATIONFAILED");
}
