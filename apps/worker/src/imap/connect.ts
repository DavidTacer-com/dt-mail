import { ImapFlow } from "imapflow";
import type { MailboxAccount } from "../mailbox/account.js";

/** Why a connection failed, without any server text (it can echo the user name). */
export type ImapFailureKind = "auth" | "network" | "protocol";

export class ImapConnectError extends Error {
  constructor(
    readonly kind: ImapFailureKind,
    /** Node/imapflow error code (`ECONNREFUSED`, `AUTHENTICATIONFAILED`, ...) when one exists. */
    readonly code: string | undefined,
    options?: { cause?: unknown },
  ) {
    super(`IMAP connection failed (${kind}${code ? `, ${code}` : ""})`, options);
    this.name = "ImapConnectError";
  }
}

export interface ConnectOptions {
  /** Connection and greeting timeout in ms (default 15 s). */
  timeoutMs?: number;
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
    auth: { user: account.username, pass: account.password },
    logger: false,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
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

export function classifyConnectError(error: unknown): ImapConnectError {
  const e = (error ?? {}) as { authenticationFailed?: boolean; code?: unknown; serverResponseCode?: unknown };
  const code = typeof e.code === "string" ? e.code : typeof e.serverResponseCode === "string" ? e.serverResponseCode : undefined;
  if (e.authenticationFailed) return new ImapConnectError("auth", code ?? "AUTHENTICATIONFAILED", { cause: error });
  if (code && /^E[A-Z]+$/.test(code)) return new ImapConnectError("network", code, { cause: error });
  return new ImapConnectError("protocol", code, { cause: error });
}
