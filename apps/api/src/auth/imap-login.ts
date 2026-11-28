import { ImapFlow } from "imapflow";
import type { Endpoint } from "@dt-mail/mail-servers";

// Checks a mailbox password against the profile's IMAP server (ADR-012). The password is only sent over TLS in
// production; imapflow's logger stays off (it would log the login command).

export type ImapLoginResult = "ok" | "invalid_credentials" | "unavailable";

/** Injection token; tests replace it. */
export const IMAP_LOGIN = Symbol("IMAP_LOGIN");
export type ImapLogin = (endpoint: Endpoint, username: string, password: string) => Promise<ImapLoginResult>;

export const imapLogin: ImapLogin = async (endpoint, username, password) => {
  if (endpoint.tls === "none" && process.env.NODE_ENV === "production") return "unavailable";
  const client = new ImapFlow({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.tls === "implicit",
    ...(endpoint.tls === "implicit" ? {} : { doSTARTTLS: endpoint.tls === "starttls" }),
    // A pinned manual server (TASK-007b): connect to the checked address, check the certificate against the name.
    ...(endpoint.servername ? { servername: endpoint.servername } : {}),
    auth: { user: username, pass: password },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.logout().catch(() => client.close());
    return "ok";
  } catch (error) {
    client.close();
    const e = error as { authenticationFailed?: boolean; serverResponseCode?: unknown };
    // NO [UNAVAILABLE] is a server-side problem, not a wrong password (RFC 5530).
    if (e.authenticationFailed && e.serverResponseCode !== "UNAVAILABLE") return "invalid_credentials";
    return "unavailable";
  }
};
