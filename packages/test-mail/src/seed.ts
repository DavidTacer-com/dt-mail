import type { ImapFlow } from "imapflow";
import { buildFixtureMailbox, FIXTURE_FOLDERS, FIXTURE_USERS, type FixtureUser } from "./fixtures.js";
import { connectImap } from "./imap.js";

async function emptyFolder(client: ImapFlow, folder: string): Promise<void> {
  const existing = await client.list();
  if (!existing.some((m) => m.path === folder)) {
    await client.mailboxCreate(folder);
    return;
  }
  const lock = await client.getMailboxLock(folder);
  try {
    if (client.mailbox && client.mailbox.exists > 0) {
      await client.messageDelete("1:*");
    }
  } finally {
    lock.release();
  }
}

/** Replaces the fixture folders of one user with the fixture messages. Idempotent. */
export async function seedUser(user: FixtureUser): Promise<number> {
  const client = await connectImap(user);
  try {
    for (const folder of FIXTURE_FOLDERS) {
      await emptyFolder(client, folder);
    }
    const messages = buildFixtureMailbox(user);
    for (const m of messages) {
      await client.append(m.folder, m.raw, m.flags, m.date);
    }
    return messages.length;
  } finally {
    await client.logout();
  }
}

export async function seedAll(): Promise<Record<FixtureUser, number>> {
  const result = {} as Record<FixtureUser, number>;
  for (const user of FIXTURE_USERS) {
    result[user] = await seedUser(user);
  }
  return result;
}
