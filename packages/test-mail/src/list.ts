import { connectImap } from "./imap.js";

export interface ListedMessage {
  uid: number;
  flags: string[];
  subject: string;
  messageId: string;
}

/** Lists a folder of a test user (synthetic data only). */
export async function listFolder(user: string, folder = "INBOX"): Promise<ListedMessage[]> {
  const client = await connectImap(user);
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      const out: ListedMessage[] = [];
      if (!client.mailbox || client.mailbox.exists === 0) return out;
      for await (const msg of client.fetch("1:*", { uid: true, flags: true, envelope: true })) {
        out.push({
          uid: msg.uid,
          flags: [...(msg.flags ?? [])].sort(),
          subject: msg.envelope?.subject ?? "",
          messageId: msg.envelope?.messageId ?? "",
        });
      }
      return out;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}
