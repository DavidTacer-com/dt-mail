import type { Readable } from "node:stream";
import { ImapFlow } from "imapflow";
import type { Endpoint } from "@dt-mail/mail-servers";

// Streams one body part of a message from IMAP for the attachment endpoint (TASK-030c, ADR-011: attachments are
// fetched on demand). A connection per download, read-only SELECT, closed when the stream ends. imapflow's logger
// stays off (it would log the login and mail data). Only error kinds leave this module, never server text.

export interface PartRef {
  folderPath: string;
  uid: string;
  /** The folder's UIDVALIDITY as synced; a different value on the server means the UID no longer names this message. */
  uidvalidity: string | null;
  partId: string;
}

export interface PartStream {
  content: Readable;
  /** The part's declared charset (its MIME header), when it has one. */
  charset?: string | null;
  close(): Promise<void>;
}

export interface PartOptions {
  /** Stop after this many decoded bytes (the preview's caps, TASK-053); unset: the whole part. */
  maxBytes?: number;
}

export class ImapUnavailableError extends Error {
  override name = "ImapUnavailableError";
}

/** Injection token; tests may replace it. Resolves null when the message or part is not on the server (any more). */
export const OPEN_PART = Symbol("OPEN_PART");
export type OpenPart = (endpoint: Endpoint, username: string, password: string, ref: PartRef, options?: PartOptions) => Promise<PartStream | null>;

export const openImapPart: OpenPart = async (endpoint, username, password, ref, options = {}) => {
  if (endpoint.tls === "none" && process.env.NODE_ENV === "production") throw new ImapUnavailableError("plain IMAP refused in production");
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
    socketTimeout: 60_000,
  });
  client.on("error", () => undefined);
  const close = async () => {
    await client.logout().catch(() => client.close());
  };
  try {
    await client.connect();
  } catch {
    client.close();
    throw new ImapUnavailableError("IMAP connection failed");
  }
  try {
    let mailbox;
    try {
      mailbox = await client.mailboxOpen(ref.folderPath, { readOnly: true });
    } catch {
      await close();
      return null; // folder gone or renamed: the sync will catch up
    }
    if (ref.uidvalidity !== null && String(mailbox.uidValidity) !== ref.uidvalidity) {
      await close();
      return null;
    }
    // decodeText false: a text attachment keeps its own bytes and charset (only the transfer encoding is removed).
    const download = await client.download(ref.uid, ref.partId, { uid: true, decodeText: false, ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}) });
    if (!download.content) {
      await close();
      return null;
    }
    return { content: download.content, charset: download.meta?.charset ?? null, close };
  } catch {
    await close();
    throw new ImapUnavailableError("IMAP download failed");
  }
};
