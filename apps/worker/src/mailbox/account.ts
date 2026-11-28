/**
 * What the sync engine needs to reach one mailbox. The `mailboxes` and `credentials` tables belong to stream A
 * (TASK-005/007, ADR-023); until they exist the worker is driven through `MailboxDirectory`, and tests use the
 * local Dovecot users. The database-backed directory plugs in here later without changes to the sync code.
 */
export interface MailboxAccount {
  /** `mailboxes.id` */
  mailboxId: string;
  tenantId: string;
  imap: ImapEndpoint;
  /** IMAP login name; never logged. */
  username: string;
  /** Decrypted mailbox password, held in memory for the connection only; never logged or stored by the worker. */
  password: string;
}

export interface ImapEndpoint {
  host: string;
  port: number;
  /** `implicit`: TLS from the first byte (993); `starttls`: upgrade required; `none`: local test server only. */
  tls: "implicit" | "starttls" | "none";
  /** TLS server name when `host` is the checked address of a manual server (TASK-007b). */
  servername?: string;
}

export interface MailboxDirectory {
  /** Throws `MailboxNotFoundError` when the mailbox does not exist (or was removed). */
  get(mailboxId: string): Promise<MailboxAccount>;
}

export class MailboxNotFoundError extends Error {
  constructor(readonly mailboxId: string) {
    super(`mailbox ${mailboxId} not found`);
    this.name = "MailboxNotFoundError";
  }
}

/** In-memory directory, for tests and local runs against the Dovecot container. */
export class StaticMailboxDirectory implements MailboxDirectory {
  private readonly byId: Map<string, MailboxAccount>;

  constructor(accounts: readonly MailboxAccount[]) {
    this.byId = new Map(accounts.map((a) => [a.mailboxId, a]));
  }

  async get(mailboxId: string): Promise<MailboxAccount> {
    const account = this.byId.get(mailboxId);
    if (!account) throw new MailboxNotFoundError(mailboxId);
    return account;
  }
}
