export { createDb, DbConfigError, type CreateDbOptions } from "./client.js";
export {
  migrateDown,
  migrateToLatest,
  migrationStatus,
  MigrationError,
  type MigrationOutcome,
  type MigrationState,
} from "./migrate.js";
export { migrations } from "./migrations/index.js";
export { recordChange, recordChanges, type ChangeInput } from "./changes.js";
export { deleteExpiredIdempotencyKeys } from "./idempotency.js";
export { addressText, SEARCH_ADDRESSES_MAX, SEARCH_BODY_MAX, SEARCH_VERSION, writeSearchDocuments, type SearchDocument } from "./search.js";
export { enqueueMailJob, type MailJobInput } from "./mail-jobs.js";
export * from "./mail-state.js";
export * from "./moves.js";
export * from "./schema.js";
// Re-exported so consumers use the same Kysely as this package (one version in the tree).
export { sql, type Kysely, type RawBuilder, type Transaction } from "kysely";
