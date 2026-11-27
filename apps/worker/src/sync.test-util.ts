import { randomBytes, randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import type { MailboxAccount } from "./mailbox/account.js";

// Test-only (not built into dist). Dovecot's static passdb accepts any user on the fixture domain, so every test can
// use its own fresh, empty mailbox.

export function freshUser(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
}

export function testAccount(username: string, overrides: Partial<MailboxAccount> = {}): MailboxAccount {
  return {
    mailboxId: randomUUID(),
    tenantId: DEFAULT_TENANT_ID,
    imap: { host: mailEnv.host, port: mailEnv.imapPort, tls: "none" },
    username,
    password: mailEnv.password,
    ...overrides,
  };
}
