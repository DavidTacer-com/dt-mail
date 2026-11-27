import type { Database, Kysely } from "@dt-mail/db";
import { getServerProfile } from "@dt-mail/mail-servers";
import { readCredential, type Vault } from "@dt-mail/vault";
import { type MailboxAccount, type MailboxDirectory, MailboxNotFoundError } from "./account.js";

/**
 * The database-backed `MailboxDirectory` (TASK-018-2): the mailbox row, its server profile and its sealed password
 * from the vault (ADR-007). Only active mailboxes on an active profile are returned; an `auth_failed` mailbox is not
 * retried with a password the server already refused (a later sign-in reactivates it, ADR-012).
 */
export class DbMailboxDirectory implements MailboxDirectory {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly vault: Vault,
  ) {}

  async get(mailboxId: string): Promise<MailboxAccount> {
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["id", "tenant_id", "user_id", "mail_server_id", "username", "credential_id", "status"])
      .where("id", "=", mailboxId)
      .executeTakeFirst();
    if (!row || row.status !== "active") throw new MailboxNotFoundError(mailboxId);
    const profile = await getServerProfile(this.db, { id: row.mail_server_id, tenantId: row.tenant_id });
    if (!profile) throw new MailboxNotFoundError(mailboxId);
    if (profile.imap.tls === "none" && process.env.NODE_ENV === "production") throw new MailboxNotFoundError(mailboxId);
    const password = await readCredential(this.db, this.vault, { id: row.credential_id, tenantId: row.tenant_id, userId: row.user_id });
    return { mailboxId: row.id, tenantId: row.tenant_id, imap: profile.imap, username: row.username, password };
  }
}
