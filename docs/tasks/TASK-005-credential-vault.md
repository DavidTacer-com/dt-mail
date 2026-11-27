# TASK-005 — Credential vault
Depends on: TASK-004 (database), TASK-004b (test utilities)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-007, ADR-012, ADR-020, ADR-023), docs/02-ARCHITECTURE.md §7.1,
docs/technical/database.md, `packages/db/src/**`

## Goal
Mailbox passwords (TASK-007) and AI keys (TASK-026) can be stored so that only api and worker processes holding the
master key can read them; a database dump alone reveals nothing. Master keys are versioned and can be rotated online.

## Scope
### 1. Package `@dt-mail/vault`
- `keyring.ts`: key file `DT_VAULT_KEYS_FILE`, lines `v<version>:<base64 32 bytes>`, highest version active;
  `VaultConfigError` without key material or paths; the committed development key is refused under
  `NODE_ENV=production` (fingerprint).
- `vault.ts`: per-secret random DEK, AES-256-GCM for secret and DEK (`node:crypto`), AAD binds the secret to a context
  and the DEK to context + version; `seal`, `open`, `rewrap`; secret 1–4096 UTF-8 bytes; `VaultError`.
- `credentials.ts`: `storeCredential`, `readCredential`, `replaceCredential`, `deleteCredential` (every call scoped by
  tenant), `rotateCredentials` (re-wrap DEKs to the active version, batched, one row per transaction with
  `for update`, unreadable rows reported by id), `credentialKeyVersions`.
- CLI `dt-vault status | rotate`: prints versions, counts and ids only.
### 2. Migration `0005_credentials` (expand-only)
`id` (chosen before sealing), `tenant_id`, `user_id` (nullable, composite FK → users, cascade), `purpose`
(`mailbox_password` | `ai_api_key`), `key_version`, `wrapped_dek` (60 B), `nonce` (12 B), `ciphertext`
(17–4112 B), `created_at`, `updated_at`; index on `key_version`.
### 3. Local key and docs
`infra/local/vault/vault-keys` (public dev key, labelled). `docs/technical/vault.md` with the rotation runbook, ADR-024,
`database.md`, `monorepo.md`, technical README map. No prod compose change: the key file on the server and its mount
come with TASK-007 (Owner step), so this release needs nothing on the server.

## Decisions already made (do not re-decide)
- AES-256-GCM, per-credential data keys, versioned master key outside DB and repo (ADR-007).
- No new dependency (`node:crypto`).

## Tests
- Unit: key file (versions, comments, CRLF, malformed line not echoed, short key, v0, duplicates, empty, dev key in
  production, unreadable file by error code), vault (round trip, no plaintext/key in output, fresh DEK/nonce, tamper
  each part, wrong context/key/version, unknown version, malformed sizes, 1/4096/0/4097 bytes, rewrap), CLI args.
- Integration (real Postgres): store/read, table dump without the secret (text, hex, base64), other tenant cannot
  read/replace/delete and the row is unchanged, swapped/relabelled rows fail, replace under the active key, cascade on
  user delete, constraints, rotation (batches, ciphertexts unchanged, old key removable, idempotent), unreadable row
  reported, CLI output (no secret, key, host or password).

## Deliberate breaks
1. AAD dropped (empty) in seal and open → swap and wrong-context tests fail.
2. Tenant filter dropped from `readCredential` → cross-tenant test fails.
3. Dev-key refusal disabled → production test fails.

## Must not touch
`apps/web`, `infra/prod/**` (no server step in this task), applied migrations, existing ADRs, secrets, servers.

## Allowed dependencies
None new.

## Acceptance criteria
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int` pass locally and in CI.
- Deliberate breaks shown; feedback written; runbook in `vault.md`.
