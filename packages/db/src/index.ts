export { connectionConfig, createDb, DbConfigError, type CreateDbOptions } from "./client.js";
export {
  migrateDown,
  migrateToLatest,
  migrationStatus,
  MigrationError,
  type MigrationOutcome,
  type MigrationState,
} from "./migrate.js";
export { migrations } from "./migrations/index.js";
export { CHANGES_CHANNEL, parseChangeNotice, recordChange, recordChanges, type ChangeInput, type ChangeNotice } from "./changes.js";
export { listenChanges, listenChannel, type ChangeListener, type ChangeListenerOptions, type ChannelListenerOptions } from "./listener.js";
export { parseSyncNowPayload, requestSyncNow, SYNC_NOW_CHANNEL } from "./sync-now.js";
export { deleteExpiredIdempotencyKeys } from "./idempotency.js";
export { CONTACTS_VERSION, recordContactEvents, type ContactEvent, type ContactsOwner } from "./contacts.js";
export { addressText, SEARCH_ADDRESSES_MAX, SEARCH_BODY_MAX, SEARCH_VERSION, writeSearchDocuments, type SearchDocument } from "./search.js";
export { enqueueMailJob, type MailJobInput } from "./mail-jobs.js";
export * from "./mail-state.js";
export * from "./moves.js";
export * from "./role-folders.js";
export * from "./folder-admin.js";
export * from "./expunge.js";
export * from "./mailbox-purge.js";
export * from "./upload-cleanup.js";
export * from "./snooze.js";
export * from "./rules.js";
export * from "./reply-nudges.js";
export * from "./schema.js";
// Re-exported so consumers use the same Kysely as this package (one version in the tree).
export { sql, type Kysely, type RawBuilder, type Transaction } from "kysely";
