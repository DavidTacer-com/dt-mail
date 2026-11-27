# Vault — `packages/vault` (TASK-005, ADR-007, ADR-024)

Status: **Built**. Not used by an endpoint yet (TASK-007 stores mailbox passwords); not configured on prod yet.

## What it does
Stores secrets that must be recoverable (mailbox passwords for background sync, AI keys) so that a database leak
alone exposes none of them. Every secret gets its own random 256-bit data key (DEK); the secret is sealed with
AES-256-GCM under the DEK, the DEK is sealed with AES-256-GCM under a versioned master key. The database holds only
sealed values (`credentials`, `database.md`). Decryption happens in api/worker memory at connect time; secrets are
never returned by an API or logged.

## Layout (`@dt-mail/vault`)
| File | What |
|---|---|
| `src/keyring.ts` | `parseKeyFile`, `loadKeyRing(env)` (`DT_VAULT_KEYS_FILE`), `VaultConfigError`, dev-key fingerprints |
| `src/vault.ts` | `Vault.seal(secret, context)`, `open`, `rewrap`; `VaultError`; secret 1–4096 UTF-8 bytes |
| `src/credentials.ts` | `storeCredential`, `readCredential`, `replaceCredential`, `deleteCredential` (scoped by tenant, and by owner when `userId` is given: a user id or `null` for tenant-level rows), `rotateCredentials`, `credentialKeyVersions` |
| `src/cli.ts` | `dt-vault status \| rotate` |

```ts
const vault = new Vault(loadKeyRing());
const id = await storeCredential(db, vault, { tenantId, userId, purpose: "mailbox_password", secret });
const password = await readCredential(db, vault, { id, tenantId, userId }); // in memory only
// Code acting for a user always passes userId; only system code (the sync worker for its mailbox) may omit it.
```

## Sealed value
| Column | Content |
|---|---|
| `key_version` | Master key version that wraps the DEK |
| `wrapped_dek` | 12-byte nonce ‖ encrypted DEK (32) ‖ 16-byte tag (60 bytes) |
| `nonce` | 12-byte nonce of the secret |
| `ciphertext` | encrypted secret ‖ 16-byte tag |

AAD of the secret: `dt-mail/secret/v1|credential|<id>|<tenant>|<user id or "tenant">|<purpose>`; of the DEK: the same
context plus `|k<version>`. A row copied to another id, tenant, owner or purpose, or claiming another key version, does
not open (`VaultError`, tested). The DEK's AAD already rejects these; the secret's own AAD is a second check, tested
with a hand-built value whose DEK unwraps. Zeroing of key and plaintext buffers is best effort (intermediate buffers
and JS strings cannot be wiped). Error messages name the failure class only, never a secret, key or path.

## Key file
`DT_VAULT_KEYS_FILE` names a file with one key per line; `#` comments and blank lines are ignored:
```
v1:<base64 of 32 random bytes>
v2:<base64 of 32 random bytes>
```
The highest version wraps new DEKs; older versions only open existing rows. A malformed line is reported by its
number only (it may be a mistyped key). Local and CI: `infra/local/vault/vault-keys`, a **public** development key,
refused when `NODE_ENV=production`.

## Commands
| What | Command |
|---|---|
| Local status | `DT_VAULT_KEYS_FILE=infra/local/vault/vault-keys PGHOST=127.0.0.1 PGUSER=dtmail PGDATABASE=dtmail PGPASSWORD=dtmail-local pnpm --filter @dt-mail/vault run vault status` |
| Rotate | same with `rotate` |

Output: loaded versions, active version, rows per version, ids of rows that could not be opened (exit 1). Nothing else.

## Production (planned, TASK-007 — Owner steps, not done yet)
The api image will contain the CLI (`node node_modules/@dt-mail/vault/dist/cli.js`) once the api depends on the vault.
TASK-007 adds, with the Owner's ok, a key file `/opt/dt-mail/vault-keys` (mode 600, owner uid 1000 = `node` in the
images) mounted read-only into `api` and `worker`, and `DT_VAULT_KEYS_FILE` pointing at it. The Owner keeps an
off-server copy (password manager): **losing all key versions loses every stored mailbox password**; users would
then sign in again, mail on the IMAP server is not affected. Create a key with `openssl rand -base64 32` (prefix
`v1:`); the agent never sees it.

## Rotation runbook
1. Generate the next key (`openssl rand -base64 32`), append `v<N+1>:<key>` to the key file; keep the old lines.
2. Restart api and worker so new secrets use version N+1.
3. `dt-vault rotate` → `rewrapped <n>`, exit 0. It fully opens every secret before re-wrapping, so a row that no
   longer decrypts is reported (`could not open credential <id>`, exit 1) and stays at its old version → investigate.
4. `dt-vault status` → only `key version N+1`.
5. Remove the old line(s), restart api and worker, `dt-vault status` again. Update the off-server copy.
Re-wrapping keeps each secret's DEK. After a suspected master-key leak, rotate **and** replace the secrets (users
re-enter passwords, `replaceCredential`), because whoever had the old key and a database copy can open the old DEKs.

## Tests
Unit: key file parsing (versions, comments, malformed lines without echo, duplicates, empty, dev key refused in
production), seal/open round trip, no plaintext or key in the sealed value, fresh DEK and nonce, every tampered part,
wrong context, wrong key, claimed version, unknown version, 1/4096/0/4097 bytes, rewrap. Integration: store/read,
no trace of the secret in the table, other tenant cannot read/replace/delete, swapped rows, replace, cascade on user
delete, constraints, rotation in batches + idempotent + old key removable, unreadable row reported by id, CLI output
contains no secret, key or host.
