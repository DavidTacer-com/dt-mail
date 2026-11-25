import { ImapFlow } from "imapflow";
import { mailEnv } from "./env.js";

/** Opens an IMAP connection to the local test server. Plain port, no STARTTLS (local only). */
export async function connectImap(user: string, password: string = mailEnv.password): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: mailEnv.host,
    port: mailEnv.imapPort,
    secure: false,
    doSTARTTLS: false,
    auth: { user, pass: password },
    logger: false,
  });
  try {
    await client.connect();
  } catch (error) {
    const e = error as { authenticationFailed?: boolean; serverResponseCode?: string };
    if (e.authenticationFailed) {
      throw new Error(`IMAP authentication failed for ${user} (${e.serverResponseCode ?? "no response code"})`, {
        cause: error,
      });
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot connect to the test IMAP server at ${mailEnv.host}:${mailEnv.imapPort} as ${user}: ${reason}. ` +
        "Run `pnpm env:up` first.",
      { cause: error },
    );
  }
  return client;
}
