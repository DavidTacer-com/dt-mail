import { ImapFlow } from "imapflow";
import type { Endpoint } from "@dt-mail/mail-servers";

// The api's own IMAP session for folder management (TASK-067, ADR-084): one short connection per request, like the
// attachment download (TASK-030c). imapflow's logger stays off (it would log the login and folder names). Only error
// kinds leave the service, never server text.

export class FolderImapUnavailableError extends Error {
  override name = "FolderImapUnavailableError";
}

/** Injection token; tests may replace it. Resolves a connected client; the caller logs out. */
export const OPEN_FOLDER_SESSION = Symbol("OPEN_FOLDER_SESSION");
export type OpenFolderSession = (endpoint: Endpoint, username: string, password: string) => Promise<ImapFlow>;

export const openFolderSession: OpenFolderSession = async (endpoint, username, password) => {
  if (endpoint.tls === "none" && process.env.NODE_ENV === "production") throw new FolderImapUnavailableError("plain IMAP refused in production");
  const client = new ImapFlow({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.tls === "implicit",
    ...(endpoint.tls === "implicit" ? {} : { doSTARTTLS: endpoint.tls === "starttls" }),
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
  } catch {
    client.close();
    throw new FolderImapUnavailableError("IMAP connection failed");
  }
  return client;
};

/** A tagged NO / BAD of the server (not a dropped connection). */
export const refusedBy = (error: unknown): boolean => {
  const status = (error as { responseStatus?: unknown } | null)?.responseStatus;
  return status === "NO" || status === "BAD";
};

/** The response code of a tagged NO / BAD (`ALREADYEXISTS`, `NONEXISTENT`), upper case, or null. */
export function responseCode(error: unknown): string | null {
  const v = (error as { serverResponseCode?: unknown } | null)?.serverResponseCode;
  return typeof v === "string" ? v.toUpperCase().trim() : null;
}
