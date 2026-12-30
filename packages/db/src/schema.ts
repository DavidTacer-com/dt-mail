import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

// Table types of the database, written by hand (ADR-020). `expectedColumns` below lists the same columns at
// runtime; the schema integration test compares it with information_schema, so a drift fails CI.

type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export type TenantStatus = "active" | "suspended";
export type UserStatus = "active" | "suspended";
export type Locale = "sl" | "en";

export interface TenantsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  primary_domain: string | null;
  is_default: Generated<boolean>;
  theme: ColumnType<Record<string, unknown>, string | undefined, string>;
  status: Generated<TenantStatus>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface UsersTable {
  id: Generated<string>;
  tenant_id: string;
  /** The mailbox used for sign-in (ADR-012); FK (tenant_id, primary_mailbox_id) → mailboxes, set null on delete. */
  primary_mailbox_id: string | null;
  locale: Generated<Locale>;
  status: Generated<UserStatus>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** Notifications say only "Novo sporočilo v …" (no sender or subject) on every device (TASK-022-2). */
  push_hide_content: Generated<boolean>;
  /** Connected apps (MCP) with the `mail.send` scope may send only while this is on; off by default (TASK-042c, ADR-076). */
  mcp_send_enabled: Generated<boolean>;
  /** Reply reminders (TASK-064, ADR-082): days without an answer before a nudge; 0 = off, else 2, 3, 5 or 7 (default 3). */
  nudge_days: Generated<number>;
}

export interface SessionsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  /** SHA-256 of the cookie token (32 bytes); the token itself is never stored. */
  token_hash: Buffer;
  user_agent: string | null;
  created_at: CreatedAt;
  last_seen_at: Timestamp;
  expires_at: ColumnType<Date, Date | string, Date | string>;
  revoked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** Device the session belongs to (TASK-007); null only for rows from before it. */
  device_id: string | null;
  /** Absolute end of a sliding session; `expires_at` moves on use but never past this. */
  max_expires_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** `cookie` (web), `access` (native, 15 min) or `refresh` (native, rotating). TASK-007-2. */
  kind: Generated<SessionKind>;
  /** Set on a rotated refresh token: the token that replaced it (reuse → device revoked). */
  replaced_by: string | null;
}

export type SessionKind = "cookie" | "access" | "refresh";

export interface AuditLogTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string | null;
  /** Dotted action name, e.g. `session.created`. */
  action: string;
  /** Entity reference such as `user:<uuid>`; never a mail address or content. */
  target: string | null;
  at: CreatedAt;
}

export type IdempotencyMethod = "POST" | "PUT" | "PATCH" | "DELETE";
export type IdempotencyState = "in_progress" | "completed";

export interface IdempotencyKeysTable {
  tenant_id: string;
  /** `user:<uuid>` or `anonymous`. */
  principal: string;
  /** Client-chosen key, 1–255 printable ASCII. */
  key: string;
  method: IdempotencyMethod;
  /** Route template (`/api/v1/things/:id`), not the concrete path. */
  route: string;
  /** SHA-256 of method, route and canonical JSON body (32 bytes). */
  request_hash: Buffer;
  state: Generated<IdempotencyState>;
  response_status: number | null;
  /** Stored response; may contain personal data (24 h retention, never logged). */
  response_body: ColumnType<unknown, string | null | undefined, string | null>;
  created_at: CreatedAt;
  expires_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export type ChangeEntity = "thread" | "message" | "label" | "mailbox" | "draft";
export type ChangeOp = "upsert" | "delete";

export interface ChangesTable {
  /** bigint identity; pg returns it as a string. */
  seq: ColumnType<string, never, never>;
  tenant_id: string;
  user_id: string;
  entity: ChangeEntity;
  entity_id: string;
  op: ChangeOp;
  at: CreatedAt;
}

/** Role of a folder: RFC 6154 special-use attribute (lower case, without the backslash) or `inbox`. */
export type FolderSpecialUse = "inbox" | "drafts" | "sent" | "trash" | "junk" | "archive" | "all" | "flagged";
/** `server`: SPECIAL-USE attribute from LIST; `name`: matched by folder name (server without SPECIAL-USE, or INBOX). */
export type FolderSpecialUseSource = "server" | "name";

export interface FoldersTable {
  id: Generated<string>;
  tenant_id: string;
  /** FK to `mailboxes` arrives with the `mailboxes` table (stream A, TASK-007). */
  mailbox_id: string;
  /** Full IMAP path, decoded from modified UTF-7 (as imapflow uses it in commands). */
  path: string;
  /** Last path segment, for display. */
  name: string;
  parent_path: string | null;
  /** Hierarchy delimiter; null for a flat namespace. */
  delimiter: string | null;
  special_use: FolderSpecialUse | null;
  special_use_source: FolderSpecialUseSource | null;
  /** A further Sent folder (ADR-075): in the Sent view, never the folder DT Mail files its own copies in. */
  special_use_secondary: Generated<boolean>;
  subscribed: Generated<boolean>;
  /** False for \Noselect / \NonExistent folders (hierarchy only, hold no messages). */
  selectable: Generated<boolean>;
  /** bigint columns come back from pg as strings. Set by the envelope sync (TASK-009). */
  uidvalidity: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  uidnext: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  highestmodseq: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  last_synced_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** Set when a LIST answer no longer had the folder; the row is purged only if it is still missing later. */
  missing_since: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** Lowest UID stored by the initial newest-first pass (TASK-009); null = not started. */
  initial_sync_floor: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  /** Set when the initial pass has reached the oldest message; incremental sync takes over (TASK-012). */
  initial_synced_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** A full flag diff is due on the next incremental pass (a reverted write-back; TASK-013-1). */
  full_diff_requested_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /**
   * Set on a role folder the app created locally (ADR-044): `pending` until the worker has created it on the server,
   * `refused` when the server refused the CREATE. Null for every folder the server listed.
   */
  server_create: ColumnType<FolderServerCreate | null, FolderServerCreate | null | undefined, FolderServerCreate | null>;
  /** When `server_create` was last set (a refusal is remembered for a while, then the next action tries again). */
  server_create_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export type FolderServerCreate = "pending" | "refused";

/** An address from the IMAP envelope; `name` is the decoded display name ("" when absent). */
export interface MailAddress {
  name: string;
  address: string;
}

type AddressList = ColumnType<MailAddress[], string | undefined, string>;
type BigintCol = ColumnType<string, string | number, string | number>;

export interface MessagesTable {
  id: Generated<string>;
  tenant_id: string;
  mailbox_id: string;
  /** `m:<Message-ID>` or `h:<sha256>` fallback; unique per mailbox (de-duplication, architecture §4.5). */
  identity_key: string;
  message_id_hdr: string | null;
  in_reply_to: string | null;
  references: ColumnType<string[], string[] | undefined, string[]>;
  subject: string | null;
  from_addrs: AddressList;
  to_addrs: AddressList;
  cc_addrs: AddressList;
  bcc_addrs: AddressList;
  reply_to_addrs: AddressList;
  /** Date header; null when missing or unparsable. */
  sent_at: Date | null;
  /** Earliest INTERNALDATE of the message's locations. */
  received_at: ColumnType<Date, Date | string, Date | string>;
  size: number;
  has_attachments: Generated<boolean>;
  /** Derived from `message_locations`: seen in every location; flagged/answered/draft in any. */
  seen: Generated<boolean>;
  flagged: Generated<boolean>;
  answered: Generated<boolean>;
  draft: Generated<boolean>;
  /** Set by threading (TASK-011). */
  thread_id: string | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** List preview built from the body (TASK-010, rules TASK-011b). */
  snippet: string | null;
  /** Rules version the snippet was built with (`SNIPPET_VERSION` of `@dt-mail/mail-html`); lower = rebuilt (ADR-038). */
  snippet_version: Generated<number>;
  /**
   * Sanitiser rules version the stored body was made with (`BODY_VERSION` of `@dt-mail/mail-html`); lower = re-fetched
   * and re-sanitised by the worker (ADR-040).
   */
  body_version: Generated<number>;
  /**
   * Search rules version of the message's `message_search` row (`SEARCH_VERSION`, ADR-043); 0 = not indexed yet, or the
   * body was stored or replaced since. The worker indexes rows below the current version.
   */
  search_version: Generated<number>;
  /** Contacts rules version the message was counted with (`CONTACTS_VERSION`, ADR-055); 0 = not counted yet. */
  contacts_version: Generated<number>;
  body_state: Generated<BodyState>;
  /** Error kind/code of the last failed body fetch; never server or mail text. */
  body_error: string | null;
  /** Fetch attempts that ended in a transient error or a dead connection; reset on success. */
  body_attempts: Generated<number>;
  /** Set by the API when a client opened a message whose body is still pending (lazy fetch, TASK-031). */
  body_requested_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** The `drafts` row of this IMAP draft copy (header X-DT-Draft-Id, TASK-031-3); FK added with `drafts` (TASK-018). */
  draft_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** First https URI of List-Unsubscribe (TASK-061, ADR-080). */
  unsubscribe_url: ColumnType<string | null, string | null | undefined, string | null>;
  /** First mailto: URI of List-Unsubscribe. */
  unsubscribe_mailto: ColumnType<string | null, string | null | undefined, string | null>;
  /** RFC 8058 one-click: List-Unsubscribe-Post is `List-Unsubscribe=One-Click` and `unsubscribe_url` is set. */
  unsubscribe_one_click: Generated<boolean>;
  /** The sync read the two headers; false only for rows stored before migration 0050 (backfilled by the worker). */
  unsubscribe_checked: Generated<boolean>;
  unsubscribed_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  unsubscribed_via: ColumnType<UnsubscribeVia | null, UnsubscribeVia | null | undefined, UnsubscribeVia | null>;
}

export type UnsubscribeVia = "one_click" | "mailto" | "link";

export type BodyState = "pending" | "fetched" | "failed";

export interface ThreadsTable {
  id: Generated<string>;
  tenant_id: string;
  mailbox_id: string;
  /** Subject without Re:/Fwd:/[list] prefixes, lower case; '' when empty (no subject fallback then). */
  subject_norm: Generated<string>;
  first_message_at: Date | null;
  /** Newest non-draft message (the list's sort time); a thread with only drafts: its newest draft (ADR-063). */
  last_message_at: Date | null;
  /** Newest draft of the thread, null when it has none: the Drafts view's sort time (ADR-063). */
  last_draft_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Rules version of the list columns (`THREAD_AGGREGATE_VERSION`); lower = recomputed by the worker (ADR-063). */
  aggregate_version: Generated<number>;
  message_count: Generated<number>;
  unread_count: Generated<number>;
  has_attachments: Generated<boolean>;
  flagged: Generated<boolean>;
  /** Senders, latest first, at most 10. */
  participants: ColumnType<MailAddress[], string | undefined, string>;
  snippet: string | null;
  /** Snooze (TASK-059, ADR-078): the wake time; null = not snoozed. Local only, never written to IMAP. */
  snoozed_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** When the user snoozed it (null exactly when `snoozed_until` is): mail received after it wakes the thread. */
  snoozed_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** The last wake: the Inbox sorts by `greatest(last_message_at, woke_at)`, so a woken thread is on top. */
  woke_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface ThreadRefsTable {
  mailbox_id: string;
  /** A Message-ID the thread has seen (own, In-Reply-To or References of any of its messages). */
  ref_id: string;
  tenant_id: string;
  thread_id: string;
}

export interface MessageBodiesTable {
  message_id: string;
  tenant_id: string;
  text_body: string | null;
  /** Sanitised HTML; remote images have `data-dt-src` instead of `src`. */
  html_body: string | null;
  remote_images: Generated<number>;
  /** A text part was longer than the stored limit. */
  truncated: Generated<boolean>;
  fetched_at: CreatedAt;
}

/** Full-text search document of one message (TASK-020, ADR-043); written only through `writeSearchDocuments`. */
export interface MessageSearchTable {
  message_id: string;
  tenant_id: string;
  mailbox_id: string;
  /** Weighted tsvector over the `dt_search` configuration: A subject, B from, C to/cc/bcc, D body text. */
  tsv: string;
  indexed_at: CreatedAt;
}

export interface AttachmentsTable {
  id: Generated<string>;
  tenant_id: string;
  message_id: string;
  /** IMAP body part number (`2`, `1.2`), used to fetch the content on demand. */
  part_id: string;
  filename: string | null;
  mime: string;
  /** Size of the encoded part on the server (bigint as string). */
  size: ColumnType<string, string | number, string | number>;
  content_id: string | null;
  /** An inline image referenced by Content-ID from the HTML. */
  inline: Generated<boolean>;
  storage_key: string | null;
}

export interface MessageLocationsTable {
  folder_id: string;
  uid: BigintCol;
  tenant_id: string;
  message_id: string;
  modseq: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  seen: Generated<boolean>;
  flagged: Generated<boolean>;
  answered: Generated<boolean>;
  draft: Generated<boolean>;
  /** Other IMAP flags and keywords as listed by the server (`$Forwarded`, `$Junk`, ...). */
  keywords: ColumnType<string[], string[] | undefined, string[]>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export type CredentialPurpose = "mailbox_password" | "ai_api_key";

export interface CredentialsTable {
  /** Chosen by the vault before sealing: the id is part of the sealed value's context. */
  id: string;
  tenant_id: string;
  /** Owner of a user's secret (deleted with the user); null for tenant-level secrets. */
  user_id: string | null;
  purpose: CredentialPurpose;
  /** Master key version that wraps `wrapped_dek`. */
  key_version: number;
  /** nonce ‖ encrypted data key ‖ tag (60 bytes). */
  wrapped_dek: Buffer;
  nonce: Buffer;
  /** Encrypted secret ‖ tag. */
  ciphertext: Buffer;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export type TlsMode = "implicit" | "starttls" | "none";
export type MailServerStatus = "active" | "disabled";
export type MailServerMatchKind = "domain" | "mx";
export type MailServerKind = "preconfigured" | "manual";

export interface MailServersTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  imap_host: string;
  imap_port: number;
  /** `implicit`: TLS from the first byte; `starttls`: upgrade required; `none`: local test servers only. */
  imap_tls: TlsMode;
  smtp_host: string;
  smtp_port: number;
  smtp_tls: TlsMode;
  status: Generated<MailServerStatus>;
  /** `manual`: settings a user typed for one mailbox (TASK-007b); never matched by domain or MX. */
  kind: Generated<MailServerKind>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface MailServerMatchesTable {
  tenant_id: string;
  /** `domain`: the address's domain; `mx`: a host its MX record points at. */
  kind: MailServerMatchKind;
  /** Lower-case ASCII host name (IDN as punycode). */
  value: string;
  mail_server_id: string;
}

/** `removing`: the user removed it (TASK-023-2); hidden everywhere, never synced, its cache is being purged. */
export type MailboxStatus = "active" | "auth_failed" | "removing";
export type DevicePlatform = "web" | "ios" | "android" | "macos" | "windows" | "linux" | "other";

/** TASK-013-1: a flag change not yet written to IMAP (the sync leaves that flag of that location alone). */
export interface PendingFlagOpsTable {
  folder_id: string;
  uid: ColumnType<string, string | number, string | number>;
  flag: "\\Seen" | "\\Flagged";
  tenant_id: string;
  mailbox_id: string;
  message_id: string;
  value: boolean;
  previous: boolean;
  seq: ColumnType<string, never, never>;
  created_at: CreatedAt;
}

/** TASK-013-2: a move not yet done on the server; the location is (to_folder_id, local_uid) meanwhile. */
export interface PendingMovesTable {
  id: Generated<string>;
  tenant_id: string;
  mailbox_id: string;
  message_id: string;
  from_folder_id: string;
  from_uidvalidity: ColumnType<string, string | number, string | number>;
  from_uid: ColumnType<string, string | number, string | number>;
  to_folder_id: string;
  local_uid: ColumnType<string, string | number, string | number>;
  copied_uid: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  seq: ColumnType<string, never, never>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

/** TASK-023-1: a location deleted forever locally that the worker still has to expunge on the server (ADR-045). */
export interface PendingExpungesTable {
  folder_id: string;
  uid: ColumnType<string, string | number, string | number>;
  /** The folder's UIDVALIDITY when the user acted; another one now = the UID names another message, the row is dropped. */
  uidvalidity: ColumnType<string, string | number, string | number>;
  tenant_id: string;
  mailbox_id: string;
  seq: ColumnType<string, never, never>;
  created_at: CreatedAt;
}

/**
 * One undo entry: a flag of a location (TASK-013-1; older rows have no `kind`), a moved message (TASK-013-2) or a thread's
 * snooze state before the action (TASK-059).
 */
export type UndoEntry = UndoFlagEntry | UndoMoveEntry | UndoSnoozeEntry;

export interface UndoSnoozeEntry {
  kind: "snooze";
  threadId: string;
  /** The thread's `snoozed_until`, `snoozed_at` and `woke_at` before the action (ISO strings or null), put back as they were. */
  snoozedUntil: string | null;
  snoozedAt: string | null;
  wokeAt: string | null;
}

export interface UndoMoveEntry {
  kind: "move";
  messageId: string;
  /** Where the action put it (its location there is moved back). */
  fromFolderId: string;
  /** Where it was before the action. */
  toFolderId: string;
  /** The location's UID in `fromFolderId` right after the action (a placeholder); entries before review round 1 have none. */
  uid?: string;
}

export interface UndoFlagEntry {
  kind?: "flag";
  folderId: string;
  /** The folder's UIDVALIDITY when the snapshot was taken: after a reset the UID means another message. */
  uidvalidity: string;
  uid: string;
  flag: "\\Seen" | "\\Flagged";
  value: boolean;
}

export interface UndoSnapshotsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  entries: ColumnType<UndoEntry[], string, string>;
  created_at: CreatedAt;
  expires_at: ColumnType<Date, Date | string | undefined, Date | string>;
  used_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** TASK-012-2: the worker that currently owns a mailbox (sync, IDLE, mail jobs). */
export interface MailboxLeasesTable {
  mailbox_id: string;
  tenant_id: string;
  owner: string;
  acquired_at: CreatedAt;
  expires_at: ColumnType<Date, Date | string, Date | string>;
}

export interface MailboxesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  /** Canonical address; personal data, never logged. */
  address: string;
  mail_server_id: string;
  username: string;
  /** Null only while the mailbox is `removing` (the credential is deleted at once, TASK-023-2). */
  credential_id: string | null;
  display_name: string | null;
  status: Generated<MailboxStatus>;
  /** On a manual server: the address is unique per user only (TASK-007b), not per tenant. */
  manual: Generated<boolean>;
  /** The account's primary mailbox, shown as its address (mirrors users.primary_mailbox_id); one per user (TASK-036). */
  is_primary: Generated<boolean>;
  /** A sign-in identity of the account (several per account, always set on the primary); unique per tenant and address (ADR-052). */
  sign_in: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** When a refused password paused it (`auth_failed`); null while active (TASK-023-3). */
  paused_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** Its cached mail was purged after 7 days paused (TASK-023-3); cleared when a new password resumes it. */
  cache_purged_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** The one-time seed of `display_name` from Sent ran, or the user set or cleared the name (TASK-037, ADR-050). */
  display_name_seeded_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** New Inbox mail of this mailbox is pushed to the user's devices (TASK-022-2); on by default. */
  push_new_mail: Generated<boolean>;
  /**
   * Cleaned signature HTML (TASK-041, ADR-067); null = none. ≤ 10 240 UTF-8 bytes for a simple signature, ≤ 32 768 for
   * an HTML one (TASK-041b, ADR-070; the database checks 32 768).
   */
  signature_html: ColumnType<string | null, string | null | undefined, string | null>;
  /** The composer inserts the signature in new messages (default on). */
  signature_on_new: Generated<boolean>;
  /** The composer inserts the signature in replies and forwards, and the api in a forward draft (default on). */
  signature_on_reply: Generated<boolean>;
  /** How the signature was written: `simple` (the composer's editor) or `html` (pasted HTML code; TASK-041b, ADR-070). */
  signature_mode: ColumnType<"simple" | "html", "simple" | "html" | undefined, "simple" | "html">;
  /** When the api last created, renamed or deleted one of its folders (TASK-067); folder discovery drops older LISTs. */
  folders_changed_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export type PushTargetKind = "webpush" | "apns" | "fcm" | "expo";

/** Where a user's notifications go (TASK-022-2, ADR-058, channel-neutral per ADR-013). */
export interface PushTargetsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  kind: Generated<PushTargetKind>;
  /** The push service's capability URL; never logged, never returned by the api. */
  endpoint: string;
  p256dh: string | null;
  auth: string | null;
  /** Server public key the subscription was made with (base64url). */
  vapid_key: string | null;
  label: Generated<string>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  last_success_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  failure_count: Generated<number>;
  retry_after: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  last_status: number | null;
}

/** Subscribe and test calls, for rate limits (TASK-022-2). */
export interface PushRequestsTable {
  tenant_id: string;
  user_id: string;
  action: "subscribe" | "test";
  at: Generated<Date>;
}

/** A message to notify about (unique: dedupe) or a test notification (TASK-022-2). */
export interface PushEventsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  kind: "mail" | "test" | "app_send" | "snooze";
  mailbox_id: string | null;
  message_id: string | null;
  /** kind `app_send`: the connected app's scheduled send to announce (TASK-042c, ADR-076). */
  outbox_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** kind `snooze`: the conversation that woke (TASK-059, ADR-078). */
  thread_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: CreatedAt;
  sent_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export type AiMode = "off" | "byok" | "managed";
export type AiProviderKind = "anthropic" | "openai";

/**
 * AI access settings (TASK-026, ADR-014/059): one row per tenant (`user_id` null) and per user. `mode` null on a user row
 * = follow the tenant; no row = off.
 */
export interface AiSettingsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string | null;
  mode: AiMode | null;
  /** The provider of the BYOK key (TASK-073): Anthropic, or an OpenAI-compatible endpoint. Managed is always Anthropic. */
  provider: Generated<AiProviderKind>;
  /** OpenAI-compatible only: the API prefix (e.g. `https://api.openai.com/v1`); null = the default. */
  base_url: string | null;
  /** OpenAI-compatible only: model ids of the `fast` and `smart` classes; null = the configured default. */
  model_fast: string | null;
  model_smart: string | null;
  /** BYOK key: a `credentials` row (purpose `ai_api_key`); the key itself is never here. */
  credential_id: string | null;
  key_last4: string | null;
  /** Platform admin flag: the managed plan is enabled for this user or tenant. */
  managed_allowed: Generated<boolean>;
  /** Monthly token quota of the managed plan; null = the configured default. */
  managed_monthly_tokens: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

/** One provider call or key check (TASK-026): never a prompt, a completion or mail content. */
export interface AiUsageTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  feature: string;
  provider: string;
  model: string;
  mode: "byok" | "managed";
  input_tokens: Generated<number>;
  output_tokens: Generated<number>;
  outcome: Generated<"pending" | "ok" | "error">;
  error_code: string | null;
  created_at: Generated<Date>;
}

/**
 * The latest AI summary of a thread per user (TASK-028b, ADR-065): derived mail content like the mail cache, not a log; one
 * row per (user, thread), replaced by the next summary. Deleted with the thread, the mailbox, the user and when AI is off.
 */
export interface AiSummariesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  thread_id: string;
  /** The newest message the summary covered; newer non-draft messages make it stale. */
  based_on_message_id: string;
  language: "sl" | "en";
  text: string;
  /** Older messages the context cap left out (ADR-061). */
  omitted_blocks: Generated<number>;
  model: string;
  created_at: Generated<Date>;
}

/** OAuth clients of the MCP endpoint (TASK-042, ADR-068): DCR registrations and Client ID Metadata Documents. */
export interface OauthClientsTable {
  id: Generated<string>;
  tenant_id: string;
  /** Random for DCR; the document's https URL for CIMD. */
  client_id: string;
  kind: "dcr" | "cimd";
  /** Self-declared by the client; shown as not verified. Null when it gave none. */
  client_name: string | null;
  application_type: Generated<"web" | "native">;
  redirect_uris: string[];
  /** SHA-256 of the registering IP (DCR rate limit); never the IP itself. */
  registered_ip_hash: Buffer | null;
  /** CIMD: until when the fetched document may be used without fetching it again. */
  metadata_expires_at: Date | null;
  created_at: Generated<Date>;
  last_used_at: Date | null;
  /** `private_key_jwt` only for CIMD clients whose document names it, with `jwks_uri` (TASK-042b, ADR-071). */
  token_endpoint_auth_method: Generated<"none" | "private_key_jwt">;
  jwks_uri: string | null;
  token_endpoint_auth_signing_alg: "RS256" | "ES256" | null;
}

/** `jti` of accepted client assertions (hashed), kept until the assertion expires: single use (ADR-071). */
export interface OauthAssertionJtisTable {
  tenant_id: string;
  client_id: string;
  jti_hash: Buffer;
  expires_at: Date;
}

/** An authorisation waiting for consent (10 minutes). */
export interface OauthRequestsTable {
  id: Generated<string>;
  id_hash: Buffer;
  tenant_id: string;
  client_id: string;
  redirect_uri: string;
  scopes: string[];
  state: string | null;
  code_challenge: string;
  resource: string;
  /** The first signed-in user who opened the consent page. */
  user_id: string | null;
  expires_at: Date;
  created_at: Generated<Date>;
}

/** A connected app: a user's approval of a client with its scopes. */
export interface OauthGrantsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  client_id: string;
  client_name: string | null;
  redirect_host: string;
  scopes: string[];
  created_at: Generated<Date>;
  last_used_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: "user" | "token_reuse" | "code_reuse" | "user_disabled" | "expired" | null;
}

/** Authorization codes (60 s, single use). */
export interface OauthCodesTable {
  code_hash: Buffer;
  tenant_id: string;
  grant_id: string;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  expires_at: Date;
  used_at: Date | null;
}

/** Access and refresh tokens of a grant, stored hashed. */
export interface OauthTokensTable {
  token_hash: Buffer;
  tenant_id: string;
  grant_id: string;
  kind: "access" | "refresh";
  scopes: string[];
  resource: string;
  expires_at: Date;
  created_at: Generated<Date>;
  rotated_at: Date | null;
  revoked_at: Date | null;
}

/** One MCP tool call (TASK-042-2): ids and counts only; audit and rate limits. */
export interface McpUsageTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  grant_id: string;
  tool: string;
  outcome: "ok" | "error" | "rate_limited" | "forbidden";
  result_count: Generated<number>;
  duration_ms: Generated<number>;
  created_at: Generated<Date>;
}

/** What a rule or the block list does with a message: `junk` is Spam (TASK-060, ADR-079). */
export type RuleMove = "archive" | "junk" | "trash" | "folder";

/** A user's rule (filter, TASK-060, ADR-079): all-of conditions, flag actions and at most one move. */
export interface MailRulesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  /** null = every mailbox of the user. */
  mailbox_id: string | null;
  position: number;
  enabled: Generated<boolean>;
  from_contains: string | null;
  to_contains: string | null;
  subject_contains: string | null;
  has_attachment: Generated<boolean>;
  mark_read: Generated<boolean>;
  star: Generated<boolean>;
  move_to: RuleMove | null;
  folder_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** A blocked From address or domain (TASK-060, ADR-079), lower case; mail from it goes to Spam on arrival. */
export interface BlockedSendersTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  kind: "address" | "domain";
  value: string;
  created_at: Generated<Date>;
}

/** The decision for a message the worker still has to apply (TASK-060, ADR-079); deleted once applied. */
export interface MailRuleQueueTable {
  message_id: string;
  tenant_id: string;
  mailbox_id: string;
  reason: "rule" | "blocked";
  mark_read: Generated<boolean>;
  star: Generated<boolean>;
  move_to: RuleMove | null;
  folder_id: string | null;
  created_at: Generated<Date>;
}

/** Automatic reply of a user (TASK-083, ADR-091): on/off, window, the shared subject and text. */
export interface AutoReplySettingsTable {
  tenant_id: string;
  user_id: string;
  enabled: Generated<boolean>;
  starts_at: Date | null;
  ends_at: Date | null;
  subject: Generated<string>;
  body: Generated<string>;
  /** Set when the reply is switched on or its text changes: every sender may get one reply again. */
  period_started_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** A mailbox that answers (TASK-083); `subject`/`body` null = the shared text. */
export interface AutoReplyMailboxesTable {
  mailbox_id: string;
  tenant_id: string;
  user_id: string;
  subject: string | null;
  body: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** A new Inbox message the worker will answer (TASK-083); `started_at` = submission started (never twice). */
export interface AutoReplyQueueTable {
  message_id: string;
  tenant_id: string;
  mailbox_id: string;
  started_at: Date | null;
  created_at: Generated<Date>;
}

/** When a sender (lower-case address) last got an automatic reply from a mailbox (TASK-083). */
export interface AutoReplySentTable {
  mailbox_id: string;
  address: string;
  tenant_id: string;
  sent_at: Generated<Date>;
}

/** A closed announcement (TASK-052, ADR-073): shown once per user, whatever the device. */
export interface AnnouncementDismissalsTable {
  tenant_id: string;
  user_id: string;
  announcement_id: string;
  dismissed_at: Generated<Date>;
}

export type ReplyNudgeState = "active" | "skipped" | "dismissed" | "cleared";
export type ReplyNudgeReason = "self" | "no_reply" | "bulk" | "automatic";

/**
 * Reply reminders (TASK-064, ADR-082): one row per own sent message the worker judged (once per message). `active` is shown
 * at the top of the Inbox; ids, times and a reason code only.
 */
export interface ReplyNudgesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  message_id: string;
  state: ReplyNudgeState;
  /** Why a `skipped` row is not shown; null otherwise. */
  reason: ReplyNudgeReason | null;
  /** The sent message's time (`messages.received_at`). */
  sent_at: ColumnType<Date, Date | string, Date | string>;
  /** When the worker made it active (or judged it). */
  due_at: ColumnType<Date, Date | string, Date | string>;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

/** Recipient suggestions (TASK-039, ADR-055): one row per mailbox and address, derived from the user's own mail. */
export interface ContactsTable {
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  /** Lower case; personal data, never logged. */
  address: string;
  name: Generated<string>;
  name_key: Generated<string>;
  name_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  sent_count: Generated<number>;
  received_count: Generated<number>;
  last_sent_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  last_seen_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export interface DevicesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  name: string;
  platform: DevicePlatform;
  created_at: CreatedAt;
  last_seen_at: Timestamp;
  revoked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export interface AuthAttemptsTable {
  id: Generated<string>;
  tenant_id: string;
  scope: "address" | "ip" | "user";
  /** SHA-256 of the normalized address or the client IP (never stored themselves). */
  key_hash: Buffer;
  at: CreatedAt;
}

/** A recipient of a draft. */
export interface MailAddressInput {
  name: string | null;
  address: string;
}

export interface UploadsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  filename: string;
  mime: string;
  /** Bytes; a pending forwarded copy carries the original's size on the server until the worker fetched it. */
  size: number;
  /** Null until `ready` (TASK-018d: forwarded copies are filled by the worker). */
  content: Buffer | null;
  /** `pending`: a forwarded attachment the worker still fetches from IMAP; `failed`: it could not (`error_code`). */
  state: Generated<UploadState>;
  error_code: string | null;
  /** The original part a forwarded copy is fetched from (null once that message is gone). */
  source_attachment_id: string | null;
  /** Content-ID of an inline image the forwarded HTML refers to (`cid:`); sent as an inline part. */
  content_id: string | null;
  created_at: CreatedAt;
}

export type UploadState = "pending" | "ready" | "failed";

export interface DraftsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  version: Generated<number>;
  reply_to_message_id: string | null;
  forward_of_message_id: string | null;
  to_addrs: ColumnType<MailAddressInput[], string | undefined, string>;
  cc_addrs: ColumnType<MailAddressInput[], string | undefined, string>;
  bcc_addrs: ColumnType<MailAddressInput[], string | undefined, string>;
  subject: Generated<string>;
  /** Sanitised before it is stored (ADR-025). */
  html: Generated<string>;
  text: Generated<string>;
  attachment_ids: ColumnType<string[], string[] | undefined, string[]>;
  /** TASK-018d: the forwarded original (header block + body), built by the api once; appended when the MIME is built. */
  forwarded_html: Generated<string>;
  forwarded_text: Generated<string>;
  deleted_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** The connected app (MCP grant) that created it, TASK-042; null for drafts made in DT Mail. */
  mcp_grant_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** TASK-063: the iMIP REPLY of an invitation answer; set only on the hidden drafts that carry one (never in Drafts). */
  calendar_reply: ColumnType<string | null, string | null | undefined, string | null>;
}

/** TASK-063 (ADR-081): an answer to a meeting invitation, carried by one send; the latest that was not undone counts. */
export interface InvitationResponsesTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  event_uid: string;
  /** RECURRENCE-ID as ISO (instant or date); '' for the whole event. */
  recurrence_id: Generated<string>;
  partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED";
  sequence: number;
  outbox_id: string;
  created_at: CreatedAt;
}

export type MailJobState = "queued" | "running" | "done" | "failed";

/** IMAP write-backs run by the worker; inserted in the transaction of the data change (TASK-018). */
export interface MailJobsTable {
  id: Generated<string>;
  tenant_id: string;
  mailbox_id: string;
  kind: string;
  payload: ColumnType<Record<string, unknown>, string | undefined, string>;
  dedupe_key: string | null;
  state: Generated<MailJobState>;
  attempts: Generated<number>;
  run_after: ColumnType<Date, Date | string | undefined, Date | string>;
  last_error_code: string | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export type OutboxState = "scheduled" | "sending" | "sent" | "failed" | "cancelled";

/** Send requests (TASK-019); the draft is frozen while one is scheduled or sending. */
export interface OutboxTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  draft_id: string;
  state: Generated<OutboxState>;
  send_at: ColumnType<Date, Date | string, Date | string>;
  message_id: string | null;
  /** Set before the SMTP submission, cleared on a definite refusal (TASK-019-2). */
  submit_started_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  smtp_accepted_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  sent_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  last_error_code: string | null;
  recipients: number;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** The connected app (MCP grant) that asked for this send; null when the user sent it in DT Mail (TASK-042c, ADR-076). */
  mcp_grant_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** The user chose the time ("Načrtuj pošiljanje", TASK-065, ADR-083); false: the undo window of a plain send. */
  scheduled: Generated<boolean>;
}

export interface Database {
  tenants: TenantsTable;
  users: UsersTable;
  sessions: SessionsTable;
  audit_log: AuditLogTable;
  idempotency_keys: IdempotencyKeysTable;
  changes: ChangesTable;
  folders: FoldersTable;
  credentials: CredentialsTable;
  messages: MessagesTable;
  message_locations: MessageLocationsTable;
  message_bodies: MessageBodiesTable;
  message_search: MessageSearchTable;
  attachments: AttachmentsTable;
  threads: ThreadsTable;
  thread_refs: ThreadRefsTable;
  mail_servers: MailServersTable;
  mail_server_matches: MailServerMatchesTable;
  mailboxes: MailboxesTable;
  mailbox_leases: MailboxLeasesTable;
  pending_flag_ops: PendingFlagOpsTable;
  pending_moves: PendingMovesTable;
  pending_expunges: PendingExpungesTable;
  undo_snapshots: UndoSnapshotsTable;
  devices: DevicesTable;
  auth_attempts: AuthAttemptsTable;
  uploads: UploadsTable;
  drafts: DraftsTable;
  mail_jobs: MailJobsTable;
  outbox: OutboxTable;
  contacts: ContactsTable;
  push_targets: PushTargetsTable;
  push_events: PushEventsTable;
  push_requests: PushRequestsTable;
  ai_settings: AiSettingsTable;
  ai_usage: AiUsageTable;
  ai_summaries: AiSummariesTable;
  oauth_clients: OauthClientsTable;
  oauth_requests: OauthRequestsTable;
  oauth_grants: OauthGrantsTable;
  oauth_codes: OauthCodesTable;
  oauth_tokens: OauthTokensTable;
  oauth_assertion_jtis: OauthAssertionJtisTable;
  mcp_usage: McpUsageTable;
  announcement_dismissals: AnnouncementDismissalsTable;
  mail_rules: MailRulesTable;
  blocked_senders: BlockedSendersTable;
  mail_rule_queue: MailRuleQueueTable;
  auto_reply_settings: AutoReplySettingsTable;
  auto_reply_mailboxes: AutoReplyMailboxesTable;
  auto_reply_queue: AutoReplyQueueTable;
  auto_reply_sent: AutoReplySentTable;
  invitation_responses: InvitationResponsesTable;
  reply_nudges: ReplyNudgesTable;
}

export type Tenant = Selectable<TenantsTable>;
export type MailRule = Selectable<MailRulesTable>;
export type NewTenant = Insertable<TenantsTable>;
export type TenantUpdate = Updateable<TenantsTable>;
export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;
export type Session = Selectable<SessionsTable>;
export type Draft = Selectable<DraftsTable>;
export type NewSession = Insertable<SessionsTable>;
export type AuditEntry = Selectable<AuditLogTable>;
export type NewAuditEntry = Insertable<AuditLogTable>;
export type IdempotencyKeyRow = Selectable<IdempotencyKeysTable>;
export type Change = Selectable<ChangesTable>;
export type Folder = Selectable<FoldersTable>;
export type NewFolder = Insertable<FoldersTable>;
export type FolderUpdate = Updateable<FoldersTable>;
export type Message = Selectable<MessagesTable>;
export type NewMessage = Insertable<MessagesTable>;
export type MessageLocation = Selectable<MessageLocationsTable>;
export type NewMessageLocation = Insertable<MessageLocationsTable>;
export type MessageBody = Selectable<MessageBodiesTable>;
export type Attachment = Selectable<AttachmentsTable>;
export type Thread = Selectable<ThreadsTable>;

type ColumnList<T> = readonly (keyof T & string)[];

export const expectedColumns: { readonly [K in keyof Database]: ColumnList<Database[K]> } = {
  tenants: ["id", "name", "slug", "primary_domain", "is_default", "theme", "status", "created_at", "updated_at"],
  users: ["id", "tenant_id", "primary_mailbox_id", "locale", "status", "created_at", "updated_at", "push_hide_content", "mcp_send_enabled", "nudge_days"],
  sessions: [
    "id",
    "tenant_id",
    "user_id",
    "token_hash",
    "user_agent",
    "created_at",
    "last_seen_at",
    "expires_at",
    "revoked_at",
    "device_id",
    "max_expires_at",
    "kind",
    "replaced_by",
  ],
  audit_log: ["id", "tenant_id", "user_id", "action", "target", "at"],
  idempotency_keys: [
    "tenant_id",
    "principal",
    "key",
    "method",
    "route",
    "request_hash",
    "state",
    "response_status",
    "response_body",
    "created_at",
    "expires_at",
  ],
  changes: ["seq", "tenant_id", "user_id", "entity", "entity_id", "op", "at"],
  folders: [
    "id",
    "tenant_id",
    "mailbox_id",
    "path",
    "name",
    "parent_path",
    "delimiter",
    "special_use",
    "special_use_source",
    "subscribed",
    "selectable",
    "uidvalidity",
    "uidnext",
    "highestmodseq",
    "last_synced_at",
    "missing_since",
    "created_at",
    "updated_at",
    "initial_sync_floor",
    "initial_synced_at",
    "full_diff_requested_at",
    "server_create",
    "server_create_at",
    "special_use_secondary",
  ],
  messages: [
    "id",
    "tenant_id",
    "mailbox_id",
    "identity_key",
    "message_id_hdr",
    "in_reply_to",
    "references",
    "subject",
    "from_addrs",
    "to_addrs",
    "cc_addrs",
    "bcc_addrs",
    "reply_to_addrs",
    "sent_at",
    "received_at",
    "size",
    "has_attachments",
    "seen",
    "flagged",
    "answered",
    "draft",
    "thread_id",
    "created_at",
    "updated_at",
    "snippet",
    "body_state",
    "body_error",
    "body_attempts",
    "body_requested_at",
    "draft_id",
    "snippet_version",
    "body_version",
    "search_version",
    "contacts_version",
    "unsubscribe_url",
    "unsubscribe_mailto",
    "unsubscribe_one_click",
    "unsubscribe_checked",
    "unsubscribed_at",
    "unsubscribed_via",
  ],
  message_bodies: ["message_id", "tenant_id", "text_body", "html_body", "remote_images", "truncated", "fetched_at"],
  message_search: ["message_id", "tenant_id", "mailbox_id", "tsv", "indexed_at"],
  contacts: ["tenant_id", "user_id", "mailbox_id", "address", "name", "name_key", "name_at", "sent_count", "received_count", "last_sent_at", "last_seen_at"],
  push_targets: ["id", "tenant_id", "user_id", "kind", "endpoint", "p256dh", "auth", "vapid_key", "label", "created_at", "updated_at", "last_success_at", "failure_count", "retry_after", "last_status"],
  push_events: ["id", "tenant_id", "user_id", "kind", "mailbox_id", "message_id", "created_at", "sent_at", "outbox_id", "thread_id"],
  push_requests: ["tenant_id", "user_id", "action", "at"],
  ai_settings: ["id", "tenant_id", "user_id", "mode", "provider", "credential_id", "key_last4", "managed_allowed", "managed_monthly_tokens", "created_at", "updated_at", "base_url", "model_fast", "model_smart"],
  ai_usage: ["id", "tenant_id", "user_id", "feature", "provider", "model", "mode", "input_tokens", "output_tokens", "outcome", "error_code", "created_at"],
  ai_summaries: ["id", "tenant_id", "user_id", "mailbox_id", "thread_id", "based_on_message_id", "language", "text", "omitted_blocks", "model", "created_at"],
  oauth_clients: ["id", "tenant_id", "client_id", "kind", "client_name", "application_type", "redirect_uris", "registered_ip_hash", "metadata_expires_at", "created_at", "last_used_at", "token_endpoint_auth_method", "jwks_uri", "token_endpoint_auth_signing_alg"],
  oauth_requests: ["id", "id_hash", "tenant_id", "client_id", "redirect_uri", "scopes", "state", "code_challenge", "resource", "user_id", "expires_at", "created_at"],
  oauth_grants: ["id", "tenant_id", "user_id", "client_id", "client_name", "redirect_host", "scopes", "created_at", "last_used_at", "revoked_at", "revoked_reason"],
  oauth_codes: ["code_hash", "tenant_id", "grant_id", "redirect_uri", "code_challenge", "resource", "expires_at", "used_at"],
  announcement_dismissals: ["tenant_id", "user_id", "announcement_id", "dismissed_at"],
  mail_rules: ["id", "tenant_id", "user_id", "mailbox_id", "position", "enabled", "from_contains", "to_contains", "subject_contains", "has_attachment", "mark_read", "star", "move_to", "folder_id", "created_at", "updated_at"],
  blocked_senders: ["id", "tenant_id", "user_id", "kind", "value", "created_at"],
  mail_rule_queue: ["message_id", "tenant_id", "mailbox_id", "reason", "mark_read", "star", "move_to", "folder_id", "created_at"],
  auto_reply_settings: ["tenant_id", "user_id", "enabled", "starts_at", "ends_at", "subject", "body", "period_started_at", "updated_at"],
  auto_reply_mailboxes: ["mailbox_id", "tenant_id", "user_id", "subject", "body", "created_at", "updated_at"],
  auto_reply_queue: ["message_id", "tenant_id", "mailbox_id", "started_at", "created_at"],
  auto_reply_sent: ["mailbox_id", "address", "tenant_id", "sent_at"],
  invitation_responses: ["id", "tenant_id", "user_id", "mailbox_id", "event_uid", "recurrence_id", "partstat", "sequence", "outbox_id", "created_at"],
  reply_nudges: ["id", "tenant_id", "user_id", "mailbox_id", "message_id", "state", "reason", "sent_at", "due_at", "created_at", "updated_at"],
  mcp_usage: ["id", "tenant_id", "user_id", "grant_id", "tool", "outcome", "result_count", "duration_ms", "created_at"],
  oauth_tokens: ["token_hash", "tenant_id", "grant_id", "kind", "scopes", "resource", "expires_at", "created_at", "rotated_at", "revoked_at"],
  oauth_assertion_jtis: ["tenant_id", "client_id", "jti_hash", "expires_at"],
  attachments: ["id", "tenant_id", "message_id", "part_id", "filename", "mime", "size", "content_id", "inline", "storage_key"],
  threads: [
    "id",
    "tenant_id",
    "mailbox_id",
    "subject_norm",
    "first_message_at",
    "last_message_at",
    "message_count",
    "unread_count",
    "has_attachments",
    "flagged",
    "participants",
    "snippet",
    "created_at",
    "updated_at",
    "last_draft_at",
    "aggregate_version",
    "snoozed_until",
    "snoozed_at",
    "woke_at",
  ],
  thread_refs: ["mailbox_id", "ref_id", "tenant_id", "thread_id"],
  message_locations: [
    "folder_id",
    "uid",
    "tenant_id",
    "message_id",
    "modseq",
    "seen",
    "flagged",
    "answered",
    "draft",
    "keywords",
    "created_at",
    "updated_at",
  ],
  credentials: [
    "id",
    "tenant_id",
    "user_id",
    "purpose",
    "key_version",
    "wrapped_dek",
    "nonce",
    "ciphertext",
    "created_at",
    "updated_at",
  ],
  mail_servers: [
    "id",
    "tenant_id",
    "name",
    "imap_host",
    "imap_port",
    "imap_tls",
    "smtp_host",
    "smtp_port",
    "smtp_tls",
    "status",
    "created_at",
    "updated_at",
    "kind",
  ],
  mail_server_matches: ["tenant_id", "kind", "value", "mail_server_id"],
  mailbox_leases: ["mailbox_id", "tenant_id", "owner", "acquired_at", "expires_at"],
  pending_flag_ops: ["folder_id", "uid", "flag", "tenant_id", "mailbox_id", "message_id", "value", "previous", "seq", "created_at"],
  pending_expunges: ["folder_id", "uid", "uidvalidity", "tenant_id", "mailbox_id", "seq", "created_at"],
  pending_moves: [
    "id",
    "tenant_id",
    "mailbox_id",
    "message_id",
    "from_folder_id",
    "from_uidvalidity",
    "from_uid",
    "to_folder_id",
    "local_uid",
    "copied_uid",
    "seq",
    "created_at",
    "updated_at",
  ],
  undo_snapshots: ["id", "tenant_id", "user_id", "entries", "created_at", "expires_at", "used_at"],
  mailboxes: [
    "id",
    "tenant_id",
    "user_id",
    "address",
    "mail_server_id",
    "username",
    "credential_id",
    "display_name",
    "status",
    "created_at",
    "updated_at",
    "manual",
    "is_primary",
    "paused_at",
    "cache_purged_at",
    "display_name_seeded_at",
    "sign_in",
    "push_new_mail",
    "signature_html",
    "signature_on_new",
    "signature_on_reply",
    "signature_mode",
    "folders_changed_at",
  ],
  devices: ["id", "tenant_id", "user_id", "name", "platform", "created_at", "last_seen_at", "revoked_at"],
  auth_attempts: ["id", "tenant_id", "scope", "key_hash", "at"],
  uploads: ["id", "tenant_id", "user_id", "filename", "mime", "size", "content", "created_at", "state", "error_code", "source_attachment_id", "content_id"],
  drafts: [
    "id",
    "tenant_id",
    "user_id",
    "mailbox_id",
    "version",
    "reply_to_message_id",
    "forward_of_message_id",
    "to_addrs",
    "cc_addrs",
    "bcc_addrs",
    "subject",
    "html",
    "text",
    "attachment_ids",
    "deleted_at",
    "created_at",
    "updated_at",
    "forwarded_html",
    "forwarded_text",
    "mcp_grant_id",
    "calendar_reply",
  ],
  mail_jobs: ["id", "tenant_id", "mailbox_id", "kind", "payload", "dedupe_key", "state", "attempts", "run_after", "last_error_code", "created_at", "updated_at"],
  outbox: ["id", "tenant_id", "user_id", "mailbox_id", "draft_id", "state", "send_at", "message_id", "smtp_accepted_at", "sent_at", "last_error_code", "recipients", "created_at", "updated_at", "submit_started_at", "mcp_grant_id", "scheduled"],
};

/** Fixed id of the `mail.datavallis.com` profile inserted by `0007_mail_servers`. */
export const DATAVALLIS_SERVER_ID = "00000000-0000-4000-8000-000000000101";

/** Fixed id of the default tenant inserted by `0001_baseline`. */
export const DEFAULT_TENANT_ID = "00000000-0000-4000-8000-000000000001";
