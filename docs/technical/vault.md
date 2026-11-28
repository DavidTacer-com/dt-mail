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

## Production (TASK-007)
`infra/prod/compose.yml` mounts `/opt/dt-mail/secrets` read-only at `/run/dt-secrets` into `api` and `worker`, with
`DT_VAULT_KEYS_FILE=/run/dt-secrets/vault-keys`. A directory mount, not a compose secret: a missing file would make a
compose secret fail `up` for the api (tested locally: `bind source path does not exist`), while a missing key in the
directory only makes sign-in answer 503 `unavailable` (the api loads the vault on first use). The images run as uid
1000 (`node`), so the directory and file belong to uid 1000, modes 700 and 600.

Owner steps (server, as root), before or right after the first release with TASK-007:
```sh
# 1. Create the key on the server. It is never printed; an existing file is never overwritten.
install -d -m 700 -o 1000 -g 1000 /opt/dt-mail/secrets
f=/opt/dt-mail/secrets/vault-keys
if [ -e "$f" ]; then echo "vault-keys exists, left as it is"; else
  (umask 077; printf 'v1:%s\n' "$(openssl rand -base64 32)" > "$f") && chown 1000:1000 "$f" && chmod 600 "$f" && echo "vault-keys created"
fi
# 2. Check (after the release): versions only, never the key.
cd /opt/dt-mail && docker compose run --rm --no-deps api node node_modules/@dt-mail/vault/dist/cli.js status
```
Expected: `dt-vault: loaded key versions 1; active 1` and `dt-vault: no credentials` (or a count after sign-ins).

**Separate step — off-server copy (Owner only):** copy the content of `/opt/dt-mail/secrets/vault-keys` into the
password manager (for example open it in your own SSH terminal and copy the line). Never paste it into a chat, a
ticket or the repository. Losing every key version loses every stored mailbox password: users sign in again, mail on
the IMAP server is not affected. The nightly database backup does not contain the key (by design); a restore on a new
server needs this file too.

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
