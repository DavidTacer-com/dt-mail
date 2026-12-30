# Database — `packages/db` (TASK-004, ADR-020)

Status: **Live on prod** since 2026-11-27 (release 9e66375, *Deploy prod* run 46002728437: `dt-db: up 0001_baseline: Success`).
`0002_idempotency_keys` and `0003_changes`: Built (TASK-004b-2), `0005_credentials`: Built (TASK-005), `0007_mail_servers`: Built (TASK-006), `0009_accounts`: Built (TASK-007), `0010_session_kinds`: Built (TASK-007-2), `0012_thread_list`: Built (TASK-031); not yet released.

## Package layout (`@dt-mail/db`)
| File | What |
|---|---|
| `src/schema.ts` | Kysely table types (`Database`), row types (`Tenant`, `NewUser`, …), `expectedColumns`, `DEFAULT_TENANT_ID` |
| `src/client.ts` | `createDb({ max?, env? })` → `Kysely<Database>` on a `pg` pool; `DbConfigError` |
| `src/migrations/NNNN_name.ts` | One migration per file (`up`, `down`) |
| `src/changes.ts`, `src/idempotency.ts` | `recordChange`, `deleteExpiredIdempotencyKeys` |
| `src/migrations/index.ts` | Static registry of all migrations (no file-system scanning) |
| `src/migrate.ts` | `migrateToLatest`, `migrateDown` (one step), `migrationStatus`; `MigrationError` |
| `src/cli.ts`, `src/cli-args.ts` | CLI `dt-db latest \| down \| status` |
| `src/db.test-util.ts` | Test-only helpers (throwaway database per test file); not built into `dist`. Other workspaces import it as `@dt-mail/db/test-util` (source condition only, so tests only) |

Table types are written by hand. The integration test compares `expectedColumns` with `information_schema`, so a
migration that adds or drops a column without updating `schema.ts` fails `pnpm test:int`.

## Connection
Only the libpq variables: `PGHOST`, `PGPORT` (default 5432), `PGUSER`, `PGPASSWORD`, `PGDATABASE`. An idle pooled
connection that fails (server restart, `57P01`) goes to `onIdleError` (default: one JSON line with the error code);
without it pg's pool would crash the process (found in TASK-004b-1; integration test). `sql` and `Kysely` are
re-exported, so consumers use this package's Kysely. `statementTimeoutMs` (default 30 s, server-side, the
connection stays usable; the api uses 10 s, the migration CLI 0 = PGOPTIONS) and TCP keepalive are set on every pool. No URL (a random
password can contain `@`, `/`, `:`). `PGHOST` or `PGDATABASE` unset → `DbConfigError` before any connection. The CLI
prints only migration names and outcomes, never connection settings (tested).

## Commands
| What | Command |
|---|---|
| Apply pending migrations locally | `pnpm env:up && pnpm db:migrate` |
| Revert the latest migration locally | `pnpm db:down` |
| Show applied / pending | `pnpm db:status` |

The root scripts default to the local Postgres of `docker-compose.yml` (`127.0.0.1:5432`, user and database
`dtmail`, password `DT_LOCAL_PG_PASSWORD` or `dtmail-local`); each `PG*` variable overrides its default.

## Writing a migration
1. New file `src/migrations/NNNN_short_name.ts` with the next free four-digit prefix; `up` and `down` with `sql`
   template statements (Kysely's schema builder is also fine). Register it in `src/migrations/index.ts`.
2. Update `src/schema.ts` (types and `expectedColumns`) and the tests.
3. **Expand → migrate → contract** (DEVELOPMENT-RULES §9): the previous release must keep working on the new schema,
   because a rollback runs old code on it. Add columns as nullable or with a default; drop or rename only in a
   later release, after no deployed code uses them. A contract (destructive) migration needs the Owner's ok and a
   manual backup (`docs/SERVER.md` §B.5) before the release.
4. Never edit a merged migration. A wrong one is fixed by a new forward migration; `down` is for local and CI only
   (`dt-db down` refuses with `NODE_ENV=production`).
5. Rollback to an older release: when the database has migrations the code does not know and every migration the
   code knows is applied, `latest` does nothing (expand-only keeps old code working). Unknown applied migrations
   while known ones are still pending is an error.

Kysely runs all pending migrations of one call in one transaction (PostgreSQL has transactional DDL) and holds a
session advisory lock (`pg_advisory_lock`), so two concurrent runs apply each migration once. A failing migration rolls back
completely (tested). Bookkeeping tables: `kysely_migration`, `kysely_migration_lock`.

## Conventions
`uuid` keys (`gen_random_uuid()`), `timestamptz` with `default now()`, `text` + `check` instead of enum types, every
tenant-owned row has `tenant_id` (ADR-006). Child rows reference `users (tenant_id, id)` with a composite foreign key,
so a row can never point at a user of another tenant. No column holds mail content, subjects, addresses or
passwords (DEVELOPMENT-RULES §17).

## Tables (`0001_baseline`)
| Table | Columns | Rules |
|---|---|---|
| `tenants` | `id`, `name`, `slug`, `primary_domain`, `is_default`, `theme` (jsonb), `status`, `created_at`, `updated_at` | slug `^[a-z0-9][a-z0-9-]{0,62}$`, unique; domain unique and lower-case; at most one `is_default` (partial unique index); status `active`/`suspended` |
| `users` | `id`, `tenant_id`, `primary_mailbox_id`, `locale`, `status`, `created_at`, `updated_at` | locale `sl`/`en` (default `sl`); unique (`tenant_id`, `id`); `primary_mailbox_id` FK added in TASK-007 |
| `sessions` | `id`, `tenant_id`, `user_id`, `token_hash`, `user_agent`, `created_at`, `last_seen_at`, `expires_at`, `revoked_at` | FK (`tenant_id`, `user_id`) → users, cascade; `token_hash` = SHA-256 of the token, exactly 32 bytes, unique; `user_agent` ≤ 512; `expires_at > created_at` |
| `audit_log` | `id` (bigint), `tenant_id`, `user_id`, `action`, `target`, `at` | `action` dotted (`session.created`); `target` an entity reference (`user:<uuid>`), ≤ 200; deleting a user keeps its entries with `user_id` null |

## Tables (`0002_idempotency_keys`, `0003_changes`, TASK-004b-2)
| Table | Columns | Rules |
|---|---|---|
| `idempotency_keys` | `tenant_id`, `principal`, `key`, `method`, `route`, `request_hash`, `state`, `response_status`, `response_body` (json), `created_at`, `expires_at` | PK (`tenant_id`, `principal`, `key`); principal `user:<uuid>` or `anonymous`; key 1–255 printable ASCII; method POST/PUT/PATCH/DELETE; hash exactly 32 bytes; `completed` needs a status 100–499; `expires_at` default `now() + 24 h`; index on `expires_at`; cascade on tenant delete. `json`, not `jsonb`: jsonb reorders keys, so a replay would differ from the first response (found by the replay test). Bodies may hold personal data: 24 h, never logged |
| `changes` | `seq` (bigint identity), `tenant_id`, `user_id`, `entity`, `entity_id`, `op`, `at` | entity `thread`/`message`/`label`/`mailbox`/`draft` (0031); op `upsert`/`delete`; FK (`tenant_id`, `user_id`) → users, cascade; index (`user_id`, `seq`) |

## Table `credentials` (`0005_credentials`, TASK-005)
| Columns | Rules |
|---|---|
| `id` (chosen by the vault before sealing), `tenant_id`, `user_id`, `purpose`, `key_version`, `wrapped_dek`, `nonce`, `ciphertext`, `created_at`, `updated_at` | purpose `mailbox_password`/`ai_api_key`; `wrapped_dek` exactly 60 bytes, `nonce` 12, `ciphertext` 17–4112 (secret 1–4096 bytes + 16-byte tag); `key_version` 1–99999 (index, for rotation); FK (`tenant_id`, `user_id`) → users, cascade (null = tenant-level secret); unique (`tenant_id`, `id`) for later composite FKs from `mailboxes`. Only sealed values: written and read through `@dt-mail/vault` (`vault.md`) |

## Tables `mail_servers`, `mail_server_matches` (`0007_mail_servers`, TASK-006)
| Table | Columns | Rules |
|---|---|---|
| `mail_servers` | `id`, `tenant_id`, `name`, `imap_host`, `imap_port`, `imap_tls`, `smtp_host`, `smtp_port`, `smtp_tls`, `status`, `created_at`, `updated_at`, `kind` | hosts lower-case DNS names ≤ 253; ports 1–65535; TLS `implicit`/`starttls`/`none`; status `active`/`disabled`; unique (`tenant_id`, `name`) and (`tenant_id`, `id`); `kind` `preconfigured`/`manual` (`0020`: settings a user typed for one mailbox, never matched, `accounts.md`) |
| `mail_server_matches` | `tenant_id`, `kind` (`domain`/`mx`), `value`, `mail_server_id` | PK (`tenant_id`, `kind`, `value`): one profile per domain and per MX host; FK (`tenant_id`, `mail_server_id`) → `mail_servers`, cascade |

Seed (Owner, 2026-11-27): `mail.datavallis.com` for the default tenant, id `00000000-0000-4000-8000-000000000101`
(`DATAVALLIS_SERVER_ID`), IMAP `mail.datavallis.com:993` implicit TLS, SMTP `mail.datavallis.com:465` implicit TLS, one
match `mx:mail.datavallis.com`, no domain list. Profiles hold no secret.

## Tables of `0009_accounts` (TASK-007)
| Table | Columns | Rules |
|---|---|---|
| `mailboxes` | `id`, `tenant_id`, `user_id`, `address`, `mail_server_id`, `username`, `credential_id`, `display_name`, `status`, `created_at`, `updated_at`, `manual`, `is_primary`, `paused_at`, `cache_purged_at`, `display_name_seeded_at`, `sign_in`, `signature_html`, `signature_on_new`, `signature_on_reply`, `signature_mode` | unique (`tenant_id`, `user_id`, `lower(address)`) (`0020`), (`tenant_id`, `lower(address)`) where `is_primary` (`0021`, ADR-037) and where `sign_in` (`0032`, ADR-052: one sign-in mailbox per address, any number of further ones), (`user_id`) where `is_primary` (`0032`); `is_primary` mirrors `users.primary_mailbox_id`; checks `not is_primary or sign_in`, `not (sign_in and manual)`; trigger `mailboxes_primary_signs_in` sets `sign_in` on a primary row; status `active`/`auth_failed`; FKs (tenant-scoped) to users (cascade), mail_servers and credentials (restrict); `address` is personal data, never logged |
| `devices` | `id`, `tenant_id`, `user_id`, `name`, `platform`, `created_at`, `last_seen_at`, `revoked_at` | platform `web`/`ios`/`android`/`macos`/`windows`/`linux`/`other`; FK to users, cascade |
| `auth_attempts` | `id`, `tenant_id`, `scope` (`address`/`ip`/`user`), `key_hash`, `at` | failed sign-ins and mailbox adds (`user` from `0020`); `key_hash` = SHA-256, never the address or IP |

Also: `sessions` gets `device_id` (FK to devices, cascade) and `max_expires_at`; foreign keys
`users (tenant_id, primary_mailbox_id)` → mailboxes (set null), `folders` and `messages (tenant_id, mailbox_id)` →
mailboxes (cascade). Test helper `createTestMailbox(db, { id?, tenantId?, address? })` in `@dt-mail/db/test-util`
creates a mailbox with its user, a placeholder credential and (outside the default tenant) a profile, for tests of
mailbox-scoped tables.

`0010_session_kinds` (TASK-007-2): `sessions.kind` (`cookie` default, `access`, `refresh`) and `sessions.replaced_by`
(FK to sessions, set null) for refresh rotation.

Helpers: `recordChange(db, change)` appends a change and returns its `seq` (a string: pg returns bigint as text). Call
it inside the transaction of the data change; given a plain `Kysely` it opens one. It first takes
`pg_advisory_xact_lock(0x0dc4, hashtext(user_id))`, so one user's changes commit in `seq` order and a sync client
never skips a lower `seq` that committed late (tested: a second writer waits for the first transaction). Keep those
transactions short; record several users in ascending user id order (no deadlock); never insert into
`changes` directly. `recordChanges(db, changes[])` (TASK-031-2) is the bulk form: the same per-user locks, taken once per user in ascending
lock-key (`hashtext`) order, then inserts in input order in chunks of 2000; repeats of one entity + id collapse to the last op at its
last position; call it last in the transaction. `deleteExpiredIdempotencyKeys(db)` removes rows past `expires_at`; scheduling it is TASK-024
(open). Test helpers for other packages: `@dt-mail/db/test-util` (source condition only, never built).

Escape trap: inside the `sql` template a backslash escape such as `\.` is lost (the template string is "cooked").
Write regex classes as `[.]`, never `\.` (found in review; covered by the audit action test).

## Tables (`0004_folders`, TASK-008)
| Table | Columns | Rules |
|---|---|---|
| `folders` | `id`, `tenant_id`, `mailbox_id`, `path`, `name`, `parent_path`, `delimiter`, `special_use`, `special_use_source`, `special_use_secondary`, `subscribed`, `selectable`, `uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`, `missing_since`, `created_at`, `updated_at` | unique (`mailbox_id`, `path`); one main folder per `special_use` per mailbox (partial unique index `folders_one_main_special_use`, 0046); further Sent folders have `special_use_secondary` (only with `sent`, ADR-075); `special_use` in inbox/drafts/sent/trash/junk/archive/all/flagged with `special_use_source` server/name, both or neither; no role when not `selectable` or `missing_since` set (missing folders are kept for a grace period, readers skip them); `delimiter` one character or null; `uidvalidity` > 0; bigint columns come back as strings; unique (`tenant_id`, `id`) |

## Tables (`0006_messages`, TASK-009)
| Table | Columns | Rules |
|---|---|---|
| `messages` | `id`, `tenant_id`, `mailbox_id`, `identity_key`, `message_id_hdr`, `in_reply_to`, `references` (text[]), `subject`, `from_addrs`, `to_addrs`, `cc_addrs`, `bcc_addrs`, `reply_to_addrs` (jsonb arrays of `{name, address}`), `sent_at`, `received_at`, `size`, `has_attachments`, `seen`, `flagged`, `answered`, `draft`, `thread_id`, `created_at`, `updated_at` | unique (`mailbox_id`, `identity_key`) = de-duplication; flags derived from the locations; `thread_id` set by TASK-011; index (`mailbox_id`, `received_at` desc); unique (`tenant_id`, `id`) |
| `message_locations` | `folder_id`, `uid`, `tenant_id`, `message_id`, `modseq`, `seen`, `flagged`, `answered`, `draft`, `keywords` (text[]), `created_at`, `updated_at` | primary key (`folder_id`, `uid`); UID 1…2³²−1; FK (`tenant_id`, `folder_id`) → folders and (`tenant_id`, `message_id`) → messages, both cascade (a location can never cross tenants) |
| `folders` (added) | `initial_sync_floor`, `initial_synced_at` | progress of the initial newest-first pass (TASK-009) |
| `folders` (added, `0026_folder_server_create`) | `server_create`, `server_create_at` | ADR-044: `pending` = a role folder the app created that is not on the server yet, `refused` = the server refused the CREATE; null for every folder the server listed; both or neither |

## Tables (`0008_message_bodies`, TASK-010)
| Table | Columns | Rules |
|---|---|---|
| `messages` (added) | `snippet`, `body_state`, `body_error`, `body_attempts` | `body_state` pending/fetched/failed (default pending); `body_error` a short kind (≤ 100); `body_attempts` ≥ 0; snippet ≤ 300; partial index (`mailbox_id`, `received_at` desc) where pending |
| `message_bodies` | `message_id` (PK), `tenant_id`, `text_body`, `html_body` (sanitised, ADR-025), `remote_images`, `truncated`, `fetched_at` | FK (`tenant_id`, `message_id`) → messages, cascade |
| `attachments` | `id`, `tenant_id`, `message_id`, `part_id`, `filename`, `mime`, `size` (encoded, bigint), `content_id`, `inline`, `storage_key` | unique (`message_id`, `part_id`); `part_id` like `2` or `1.2`; `storage_key` null = fetch from IMAP on demand; FK cascade |


## Columns (`0022_snippet_version`, TASK-011b, ADR-038)
| Table | Columns | Rules |
|---|---|---|
| `messages` (added) | `snippet_version` (smallint, default 0) | rules version the snippet was built with (`SNIPPET_VERSION` of `@dt-mail/mail-html`); the worker rebuilds fetched rows below it; index (`mailbox_id`, `snippet_version`) where `body_state = 'fetched'` |

## Columns (`0023_body_version`, TASK-016e, ADR-040)
| Table | Columns | Rules |
|---|---|---|
| `messages` (added) | `body_version` (smallint, default 0) | sanitiser rules version the stored body was made with (`BODY_VERSION` of `@dt-mail/mail-html`); the worker re-fetches and re-sanitises fetched rows below it; index (`mailbox_id`, `body_version`) where `body_state = 'fetched'`. `body_attempts` also counts transient re-fetch failures of fetched rows (reset to 0 when settled) |

## Tables (`0011_threads`, TASK-011)
| Table | Columns | Rules |
|---|---|---|
| `threads` | `id`, `tenant_id`, `mailbox_id`, `subject_norm`, `first_message_at`, `last_message_at`, `message_count`, `unread_count`, `has_attachments`, `flagged`, `participants` (jsonb, senders latest first ≤ 10), `snippet`, `created_at`, `updated_at` | `subject_norm` ≤ 500 bytes; FK (`tenant_id`, `mailbox_id`) → mailboxes, cascade; `unread_count` ≤ `message_count`; index (`mailbox_id`, `last_message_at` desc) for the list; partial index on (`mailbox_id`, `subject_norm`, `last_message_at`) for the subject fallback; unique (`tenant_id`, `id`) |
| `thread_refs` | `mailbox_id`, `ref_id`, `tenant_id`, `thread_id` | PK (`mailbox_id`, `ref_id`): every Message-ID a thread has seen; FK to threads, cascade |
| `messages` (added) | FK `messages_thread_fk` (`tenant_id`, `thread_id`) → threads, on delete set null (`thread_id`) | indexes on `thread_id` and on unthreaded messages per mailbox |

## `0012_thread_list` (TASK-031)
| Table | Change |
|---|---|
| `threads` | index `threads_mailbox_list (mailbox_id, last_message_at desc, id desc)` = keyset order of `GET /threads`; replaces `threads_mailbox_last` |
| `messages` | `body_requested_at` (timestamptz, null): a client opened the message while its body was pending (lazy fetch); partial index (`mailbox_id`, `body_requested_at`) where pending and requested |

## `0014_message_draft_id` (TASK-031-3)
| Table | Change |
|---|---|
| `messages` | `draft_id` (uuid, null): the `drafts` row of an IMAP draft copy (header `X-DT-Draft-Id`); FK `(tenant_id, draft_id) → drafts (tenant_id, id) on delete set null (draft_id)` — the column list matters: a plain `set null` would also null `tenant_id` and fail (review); partial index where not null |

## `0017_mailbox_leases` (TASK-012-2, ADR-029)
| Table | Columns | Rules |
|---|---|---|
| `mailbox_leases` | `mailbox_id` (PK), `tenant_id`, `owner`, `acquired_at`, `expires_at` | `owner` a random worker id (1–100 chars, nothing personal); FK (`tenant_id`, `mailbox_id`) → mailboxes, cascade; index on `owner`. Written only by the worker (`apps/worker/src/runner/lease.ts`) |

## `0018_flag_writeback` (TASK-013-1, ADR-031)
| Table | Columns | Rules |
|---|---|---|
| `pending_flag_ops` | `folder_id`, `uid`, `flag` (`\Seen`/`\Flagged`), `tenant_id`, `mailbox_id`, `message_id`, `value`, `previous`, `seq`, `created_at` | PK (`folder_id`, `uid`, `flag`); FK → `message_locations` (cascade) and mailboxes (cascade); `previous` = the server's value before the first pending change; `created_at` moves with every new value (the worker deletes only unchanged rows) |
| `undo_snapshots` | `id`, `tenant_id`, `user_id`, `entries` (jsonb `[{ folderId, uidvalidity, uid, flag, value }]`), `created_at`, `expires_at` (+10 min), `used_at` | FK → users (cascade); ids and flags only; `restore` skips entries whose folder is not the caller's or has another UIDVALIDITY now |
| `folders` + `full_diff_requested_at` | timestamptz, null | set by a write-back revert; the next incremental pass does a full flag diff and clears it only if unchanged since it read it |

## `0019_move_writeback` (TASK-013-2, ADR-033)
| Table | Columns | Rules |
|---|---|---|
| `message_locations` | `uid` check now `uid >= 1` | UIDs ≥ 2³² are placeholders of moves not yet on the server (`local_uid_seq`, `LOCAL_UID_BASE`); every reader that needs an IMAP UID skips them |
| `pending_flag_ops` | FK → `message_locations` | now also `on update cascade`: a pending flag change follows its location through the move |
| `pending_moves` | `id`, `tenant_id`, `mailbox_id`, `message_id`, `from_folder_id`, `from_uidvalidity`, `from_uid`, `to_folder_id`, `local_uid`, `copied_uid`, `seq`, `created_at`, `updated_at` | the location is (`to_folder_id`, `local_uid`) until the write-back; unique (`from_folder_id`, `from_uid`) and `local_uid`; `copied_uid` = COPY fallback done, only the source removal left; FKs → mailboxes, messages, both folders (cascade; a purge restores the moves first) |
| `undo_snapshots.entries` | + `{ kind: "move", messageId, fromFolderId, toFolderId }` | entries without `kind` are flag entries |

Shared mail-state helpers (`src/mail-state.ts`, moved from the worker): `lockThreads`, `refreshDerivedFlags`,
`refreshThreads`, `threadsOf`, `recordMailChanges`, `applyLocalFlagChanges` (sync-engine.md §Write-back);
`src/moves.ts`: `applyLocalMoves`, `restorePendingMoves`, `LOCAL_UID_BASE`, `isLocalUid`.

These tables hold mail data (subjects, addresses): they are the cache of ADR-002. Nothing from them goes into logs.
`messages.mailbox_id` gets its FK to `mailboxes` together with `folders.mailbox_id`.

`folders.mailbox_id` has **no foreign key yet**: `mailboxes` is stream A's table (ADR-023). The migration that
creates `mailboxes` adds `foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade`
(column comment says the same). Writer: the sync engine (`docs/technical/sync-engine.md`).

Default tenant (inserted by the migration): id `00000000-0000-4000-8000-000000000001` (`DEFAULT_TENANT_ID`), name
`DT Mail`, slug `dt`, domain `dtmail.davidtacer.com`, `is_default` true.

## `0027_pending_expunges` (TASK-023-1, ADR-045)
| Table | Columns | Notes |
|---|---|---|
| `pending_expunges` | `folder_id`, `uid`, `uidvalidity`, `tenant_id`, `mailbox_id`, `seq`, `created_at` | a server copy deleted forever locally that the worker still has to expunge; PK (`folder_id`, `uid`); `uidvalidity` = the folder's when the user acted (another one now: dropped unwritten); FKs → mailboxes, folders (cascade); index (`mailbox_id`, `seq`) |

## `0028_mailbox_removal` (TASK-023-2, ADR-046)
- `mailboxes.status` also takes `removing` (hidden, never synced, being purged); `credential_id` is nullable, with the
  check `credential_id is not null or status = 'removing'` (the credential goes with the removal request).
- Index `changes_user_entity (user_id, entity_id)`: the purge deletes the change records of the removed entities.
- `purgeMailboxData` (`src/mailbox-purge.ts`) deletes a mailbox's rows in batches of 500 (`accounts.md` §Remove).
## `0029_paused_purge` (TASK-023-3, ADR-048)
`mailboxes.paused_at` (set when a refused password pauses it, cleared when active), `mailboxes.cache_purged_at` (its
cache was purged after 7 days paused); partial index `mailboxes_paused (paused_at) where status = 'auth_failed' and
cache_purged_at is null and not is_primary`. Rows already paused at migration time get `paused_at = now()`.

## `0030_display_name_seed` (TASK-037, ADR-050)
`mailboxes.display_name_seeded_at`: the worker's one-time sender-name seed from Sent ran, or the user set or cleared the
name. Rows that had a name at migration time are marked; rows without one get the seed once.

## `0031_draft_changes` (TASK-038, ADR-053)
`changes_entity_check` now also allows `'draft'`. No data changes. Expand-only: an older api never writes the new value.

## `0033_forward` (TASK-018d, ADR-054)
- `drafts.forwarded_html` (≤ 2 000 000) / `forwarded_text` (≤ 1 000 000), default `''`: the forwarded header block and
  original, built by the api once; never changed by `PUT /drafts/:id`; appended by the worker when it builds the MIME.
- `uploads.state` `pending | ready | failed` (default `ready`: every earlier upload), `error_code` (`too_large`,
  `unavailable`), `source_attachment_id` → `attachments(id)` on delete set null (index `uploads_source`, partial: the
  mailbox purge deletes attachments in batches), `content_id` (an inline image the forwarded HTML refers to). `content`
  is nullable with `uploads_content_state`: content exactly when `ready`. `uploads_size_check` now limits only `ready`
  rows to 25 MB (a pending copy carries the original's encoded size until fetched).
- Down: pending/failed rows are deleted first (they have no content), then the columns go.

## Tables of `0013_drafts` (TASK-018)
- `uploads`: a user's uploaded files (filename cleaned, type/subtype only, ≤ 25 MB each, bytes in `content` for the
  beta like bodies, ADR-025). Per user at most 250 MB stored (checked under a per-user advisory lock). Orphans (never
  attached, taken off a draft, or their draft deleted/sent) are deleted by the worker after 24 h (TASK-044, ADR-066,
  `purgeOrphanUploads` in `upload-cleanup.ts`).
- `drafts`: composer working copy, owned by user and mailbox; `version` for optimistic concurrency; recipients as
  jsonb `[{ name, address }]`; `html` sanitised before it is stored; `attachment_ids` = upload ids; `deleted_at` set by
  DELETE until the worker has removed the IMAP copy. Reply/forward references are set null when the message goes.
- `mail_jobs`: generic IMAP write-back jobs (`sync-engine.md` §Mail jobs). Rows are inserted with `enqueueMailJob`
  in the transaction of the data change.

## Table `outbox` (`0015_outbox`, TASK-019)
Send requests: user, mailbox (cascade), draft (no cascade: the send history and the rate limit outlive drafts, which are
soft-deleted), `recipients` (to + cc + bcc, for the recipient limit), `state` (`scheduled` → `sending` → `sent` / `failed`, or `cancelled`),
`send_at` (end of the undo window), `message_id`, `submit_started_at` (`0016`, set before the SMTP submission, cleared on
a definite refusal) and `smtp_accepted_at` (set by the worker; a retry after an accepted
submission never submits again), `sent_at`, `last_error_code`. Unique: one `scheduled`/`sending` row per draft. Index
`(user_id, created_at)` for the send rate limit. `0016_send_followups` adds `submit_started_at` and partial indexes on
`drafts.reply_to_message_id` / `forward_of_message_id` (message deletes check those foreign keys). `0053_scheduled_send`
(TASK-065, ADR-083) adds `scheduled boolean not null default false` (the user chose `send_at`) and the partial index
`outbox_user_scheduled (user_id, send_at) where scheduled and state in ('scheduled', 'sending', 'failed')` for Načrtovano.

### Folder changes of the api (`0054_folder_management`, TASK-067, ADR-084)
`mailboxes.folders_changed_at timestamptz` (nullable): set (`now()`) in the transaction in which the api created, renamed
or deleted one of the mailbox's folders. Folder discovery drops a LIST answer read before it (`saveFolders` `listedAt`).
Expand-only; an older image ignores the column.

## Tests
- Unit (`pnpm test`): `createDb` config errors, registry names unique and sorted, CLI argument parsing.
- Migration tests read the migration names from the registry (`Object.keys(migrations)`), so a new migration needs
  no edits there; synthetic test migrations use `9xxx_` names.
- Integration (`pnpm test:int`): each file creates database `dtmail_t_<random>` on the local Postgres and drops it
  afterwards. Schema equals `expectedColumns`; idempotent `latest`; `down` leaves no application table and `latest`
  rebuilds the same schema; every constraint by its SQLSTATE; cascade and set-null on user delete; concurrent runs;
  atomic failure; rollback onto a newer schema; CLI (missing `PGHOST`, wrong password and refused connection print
  neither the password nor host and port, `down` refused in production).

## Production
Migrations run on every deploy before any container is replaced (`deployment.md` §Migrations on deploy).

## `0024_thread_unread_list` (TASK-034)
| Table | Change |
|---|---|
| `threads` | partial index `threads_mailbox_unread (mailbox_id, last_message_at desc, id desc) where unread_count > 0`: `GET /threads?unread=true` (the Unread view) in keyset order without walking read threads (ADR-041) |

## `0025_search` (TASK-020, ADR-043)
| Object | Change |
|---|---|
| extensions | `unaccent`, `btree_gin` (contrib, trusted since PostgreSQL 13) |
| text search configuration | `dt_search` = copy of `simple`, every token type mapped `with unaccent, simple` ("pošta" and "posta" are one lexeme; no stemming, no stop words) |
| `message_search` (new) | `message_id` (pk), `tenant_id`, `mailbox_id`, `tsv` (tsvector: A subject, B from, C to/cc/bcc, D body), `indexed_at`; FK (`tenant_id`, `message_id`) → messages, cascade; GIN index `message_search_tsv (mailbox_id, tsv)` (btree_gin: a search reads only the given mailboxes' entries). No other index on `mailbox_id`: with one the planner filtered a mailbox's rows by detoasting every vector (load test). Holds mail text like `message_bodies`; written only by `writeSearchDocuments` |
| `messages` (added) | `search_version` (smallint, default 0, ≥ 0): rules version of the row's search document (`SEARCH_VERSION` of `@dt-mail/db`); 0 = not indexed or the body changed since; index (`mailbox_id`, `search_version`) for the worker's indexing |

Helpers (`src/search.ts`): `writeSearchDocuments(db, docs, version?)` (one insert … on conflict update + one version
update; skips messages deleted meanwhile; call it in the transaction that locked the rows), `addressText(addrs)`
(name, address, local part, domain and the address split at punctuation, ≤ 8 000 characters per list),
`SEARCH_BODY_MAX` (64 000 characters of body text).

## `0034_contacts` (TASK-039, ADR-055)
Table `contacts` (one row per mailbox and address: `name`, `name_key`, `name_at`, `sent_count`, `received_count`,
`last_sent_at`, `last_seen_at`; PK `mailbox_id, address`; FK to `mailboxes` cascade; index `tenant_id, user_id`) and
`messages.contacts_version smallint default 0` + index (`mailbox_id`, `contacts_version`). Written only by the worker
(`recordContactEvents` in `@dt-mail/db`); read by `GET /contacts/suggest`. Expand-only. Status: Built.

## `0035_push` (TASK-022-3, ADR-058)
`push_targets` (channel-neutral: `kind` webpush|apns|fcm|expo; `endpoint` unique, `p256dh`, `auth`, `vapid_key`, `label`,
`last_success_at`, `failure_count`, `retry_after`, `last_status`; FK to `users` cascade; webpush rows need keys),
`push_events` (`kind` mail|test, `message_id` unique = dedupe, `mailbox_id`, `sent_at`; FKs cascade; partial index on pending),
`push_requests` (subscribe/test calls for rate limits), `mailboxes.push_new_mail boolean default true`,
`users.push_hide_content boolean default false`. Expand-only. Status: Built.

## `0037_thread_draft_order` (TASK-018f, ADR-063)
`threads.last_draft_at` (timestamptz, null = no draft; the Drafts view's sort time), `threads.aggregate_version` (smallint,
default 0; rules version of the list columns, `THREAD_AGGREGATE_VERSION`), index `threads_aggregate_rebuild (mailbox_id,
aggregate_version)` for the worker's backfill. `last_message_at` and `snippet` now follow the newest non-draft message.
Expand-only. Status: Built.

## `0049_mail_rules` (TASK-060, ADR-079)
Three new tables (expand-only; an older image ignores them):
- `mail_rules` (id, tenant/user FK to `users` on delete cascade, `mailbox_id` FK to `mailboxes` on delete cascade, null =
  every mailbox of the user; `position` ≥ 0; `enabled`; `from_contains`, `to_contains`, `subject_contains` (1–200
  characters or null); `has_attachment`; `mark_read`; `star`; `move_to` ∈ archive / junk / trash / folder or null;
  `folder_id` FK to `folders` on delete set null). Checks: at least one condition, at least one action, a folder move only
  on a rule for one mailbox, `folder_id` only with a folder move. Index `(tenant_id, user_id, position)`.
- `blocked_senders` (id, tenant/user FK on delete cascade, `kind` address | domain, `value` lower case 1–254 characters),
  unique `(user_id, kind, value)`.
- `mail_rule_queue` (`message_id` primary key, FK to `messages` on delete cascade; mailbox FK on delete cascade; `reason`
  rule | blocked; the decided `mark_read`, `star`, `move_to`, `folder_id` (set null)). Rows live from the Inbox batch that
  created the message until the worker applied them (milliseconds). Index `(mailbox_id, created_at)`.
Personal data: the condition text and blocked addresses are the user's own words; never logged. Status: Built.
## `0050_list_unsubscribe` (TASK-061, ADR-080)
On `messages`: `unsubscribe_url` (text, ≤ 2048 characters: the first https URI of List-Unsubscribe), `unsubscribe_mailto`
(text, ≤ 2048: the first mailto: URI), `unsubscribe_one_click` (boolean, default false: RFC 8058 Post value and an https
URI), `unsubscribe_checked` (boolean, default false: the sync read the headers; false only for rows stored before),
`unsubscribed_at` (timestamptz) and `unsubscribed_via` (`one_click` | `mailto` | `link`), set together (check
`messages_unsubscribed_pair`). Partial index `messages_unsubscribe_unchecked (mailbox_id, received_at desc) where not
unsubscribe_checked` for the worker's backfill. Expand-only: an older image does not read or write the columns (its rows
stay unchecked and are backfilled). Status: Built.

## `0051_invitations` (TASK-063, ADR-081)
`drafts.calendar_reply` (text, ≤ 64 KiB, null = an ordinary draft): the iMIP REPLY an invitation answer carries; such a
draft is never in the Drafts folder. `invitation_responses (id, tenant_id, user_id, mailbox_id, event_uid ≤ 1000,
recurrence_id ≤ 40 default '', partstat ACCEPTED|TENTATIVE|DECLINED, sequence, outbox_id, created_at)`, FKs to users,
mailboxes and outbox on delete cascade; indexes `(user_id, mailbox_id, event_uid, recurrence_id, created_at desc)` and
`(outbox_id)`. Expand-only (new column and table). Status: Built.

## `0048_snooze` (TASK-059, ADR-078)
`threads.snoozed_until`, `snoozed_at`, `woke_at` (timestamptz, null); check `threads_snooze_pair` (`snoozed_until` and
`snoozed_at` both set or both null). Indexes: `threads_snoozed (mailbox_id, snoozed_until, id) where snoozed_until is not
null` (the Snoozed view), `threads_snooze_due (snoozed_until) where snoozed_until is not null` (the worker's due scan),
`threads_mailbox_inbox_list (mailbox_id, greatest(last_message_at, woke_at) desc, id desc)` (the Inbox's keyset order).
`push_events.thread_id` (FK `(tenant_id, thread_id)` → threads, cascade), kind check now `mail|test|app_send|snooze`,
check `push_events_snooze_thread` (kind `snooze` exactly when `thread_id` and `mailbox_id` are set). Expand-only: an older
image ignores the columns (it lists snoozed threads in the Inbox and never wakes them; the next image wakes the due ones).
Down deletes `snooze` events first. Status: Built.

## `0046_sent_folders` (TASK-056, ADR-075)
`folders.special_use_secondary` (boolean, not null, default false): a further Sent folder of the mailbox, listed in the
Sent view, never written to as the Sent folder. Check `folders_secondary_sent_only`: the flag only with `sent` or no role
(an older image clears a secondary's role without knowing the column; the flag without a role means nothing). The unique
index `folders_one_special_use` is replaced by `folders_one_main_special_use (mailbox_id, special_use) where special_use
is not null and not special_use_secondary`. Expand-only: an older image writes one holder per role and clears the
secondaries' roles at its next discovery. Down drops the secondaries' roles first. Status: Built.

## `0056_auto_reply` (TASK-083, ADR-091)
`auto_reply_settings (tenant_id, user_id pk, enabled, starts_at, ends_at, subject, body, period_started_at, updated_at)`:
one per user; checks `starts_at < ends_at` and the lengths (subject ≤ 200, body ≤ 10,000). `auto_reply_mailboxes
(mailbox_id pk, tenant_id, user_id, subject, body, created_at, updated_at)`: the mailboxes that answer, `subject`/`body`
both null (shared text) or both set (check). `auto_reply_queue (message_id pk, tenant_id, mailbox_id, started_at,
created_at)`: a message the worker will answer; index `(mailbox_id, created_at)`. `auto_reply_sent (mailbox_id, address,
tenant_id, sent_at)`, pk `(mailbox_id, address)`: when a sender (lower-case address, needed for once-per-sender) last got a
reply; index `(mailbox_id, sent_at)` for the daily cap. Foreign keys to users, mailboxes and messages on delete cascade,
so everything goes with its user, mailbox or message. Expand-only. Status: Built.

## `0052_reply_nudges` (TASK-064, ADR-082)
`users.nudge_days smallint not null default 3`, check `in (0, 2, 3, 5, 7)` (0 = reply reminders off). `reply_nudges (id,
tenant_id, user_id, mailbox_id, message_id unique, state, reason, sent_at, due_at, created_at, updated_at)`: one row per own
sent message the worker judged, so each message gets at most one reminder. `state` `active` (shown), `skipped` (with
`reason` `self` | `no_reply` | `bulk` | `automatic`; a check ties the two), `dismissed` (the user closed it or archived,
deleted, marked as spam or moved the conversation), `cleared` (an answer came, Trash/Spam, reminders off, or 14 days
old). Foreign keys `(tenant_id, user_id)`, `(tenant_id, mailbox_id)` and `(tenant_id, message_id)` on delete cascade, so a
reminder goes with its message, mailbox and user. Partial index `reply_nudges_active (user_id, due_at desc) where state =
'active'` for the list and the clearing pass; `reply_nudges_mailbox (mailbox_id)` for the cascade. Ids, times and a reason
code only, no address or text. SQL in `packages/db/src/reply-nudges.ts` (`nudgeCandidates`, `storeNudgeVerdicts`,
`clearStaleNudges`, `dismissNudges`, `nudgeGone`). Expand-only. Status: Built.

## `0045_announcement_dismissals` (TASK-052, ADR-073)
`announcement_dismissals (tenant_id, user_id, announcement_id text, dismissed_at timestamptz default now())`, primary key
`(user_id, announcement_id)`, check on the id slug, foreign key `(tenant_id, user_id)` to `users` on delete cascade. One row
per announcement a user closed. Expand-only (new table). Status: Built.

## `0043_signature_mode` (TASK-041b, ADR-070)
`mailboxes.signature_mode` (text, not null, default `simple`, check `in ('simple', 'html')`); the signature size check
`mailboxes_signature_html_check` is recreated as `octet_length between 1 and 32768` (the api keeps 10 240 for a simple
signature). Expand-only: the code before it never writes more than 10 240 bytes. Down removes signatures over 10 240
bytes before restoring the old check. Status: Built.

## `0040_signatures` (TASK-041, ADR-067)
`mailboxes.signature_html` (null = none; check `octet_length between 1 and 10240`), `signature_on_new` and
`signature_on_reply` (boolean, not null, default true). Written only through `SignaturesService` (cleaned HTML).
Expand-only; an older image ignores the columns. Applies after `0039_upload_cleanup`. Status: Built.

## `0039_upload_cleanup` (TASK-044, ADR-066)
Index `drafts_attachment_ids` (GIN on `drafts.attachment_ids`): the orphan upload cleanup asks which drafts list an upload
(`attachment_ids && $ids`, `@> array[id]`) without scanning every draft (deleted drafts stay as rows). Expand-only.
Status: Built.

`purgeOrphanUploads(db, { graceMs?, batch? })` deletes an upload when it is older than the grace period (24 h) and no
draft needs it: none live, none deleted (discarded or sent) within the grace period, none with a `scheduled` or
`sending` outbox row. Per user: `uploads:<user>` advisory lock (the quota lock), candidate rows `for update skip locked`,
then the references are read again in a new statement, then the delete. The api's draft create/update reads the uploads it
is given `for key share` (`checkRefs`), so a save either holds the row (the cleanup skips it) or waits and finds it gone
(`attachmentIds: unknown`). Returns user ids and counts only.

## `0038_ai_summaries` (TASK-028b, ADR-065)
`ai_summaries` (`id`; `tenant_id`, `user_id` FK to `users` cascade; `mailbox_id` FK to `mailboxes` cascade; `thread_id` FK to
`threads` cascade; `based_on_message_id` (no FK); `language` sl|en; `text` 1–20,000; `omitted_blocks`; `model`; `created_at`;
unique `(tenant_id, user_id, thread_id)`; indexes on `thread_id` and `mailbox_id` for the cascades). The latest summary per
user and thread: derived mail content, not a log; no prompt. The mailbox purge deletes a mailbox's rows before its threads.
Expand-only. Status: Built.

## `0036_ai` (TASK-026-1, ADR-059)
`ai_settings` (one row per tenant (`user_id` null) and per user, unique `(tenant_id, user_id)` nulls not distinct; `mode`
off|byok|managed, null on a user row = follow the tenant, a tenant row needs one; `provider` anthropic; `credential_id` FK to
`credentials` (tenant-scoped) together with `key_last4`; `managed_allowed`; `managed_monthly_tokens`; FK to `users` cascade)
and `ai_usage` (identity PK; `feature`, `provider`, `model`, `mode` byok|managed, `input_tokens`, `output_tokens`, `outcome`
pending|ok|error, `error_code`, `created_at` clock time; index `tenant_id, user_id, created_at`; FK to `users` cascade). No
text of prompts or completions. Expand-only. Status: Built. Details: `ai.md`.
