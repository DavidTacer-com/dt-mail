# TASK-005 feedback
Status: DONE (built on `feat/TASK-005-credential-vault`, stream A)

## Models used (part — tier — subagent yes/no)
- Spec, ADR-024, implementation, tests, docs — high — no (stream A lead).
- Final review — high — fresh-context subagent; see "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run.

## What I implemented
`@dt-mail/vault` (key ring, `Vault` seal/open/rewrap, credential store, rotation, `dt-vault` CLI), migration
`0005_credentials`, committed public dev key, `vault.md` with the rotation runbook, ADR-024.

## Files changed (path — why)
- `packages/vault/**` — new package (src, unit and integration tests, package.json, tsconfigs, README).
- `packages/db/src/{schema.ts,migrations/0005_credentials.ts,migrations/index.ts}` — table and types;
  `migrate.int.test.ts`, `cli.int.test.ts` — four migrations.
- `infra/local/vault/vault-keys` — public development key.
- Docs: `docs/technical/vault.md` (new), `database.md`, `monorepo.md`, `README.md`, `docs/03-DECISIONS.md` (ADR-024),
  this spec and feedback. `pnpm-lock.yaml` (workspace package only).

## Deviations from the task (and why)
1. The task index lists a "rotation command": built as `dt-vault rotate` that re-wraps data keys only (ADR-024), not a
   full re-encryption; the leak case (rotate + replace secrets) is in the runbook.
2. No prod compose or server change in this PR: a key-file mount would fail `up` on the server until the Owner creates
   the file. It comes with TASK-007, the first code that stores a secret.

## New dependencies (package@version — why)
None (`node:crypto`).

## How to verify (command — expected result)
- `pnpm test` — 126 passed; `pnpm test:int` — 93 passed (with TASK-008 merged).
- `pnpm db:migrate` then the status command in `vault.md` → `dt-vault: loaded key versions 1; active 1`,
  `dt-vault: no credentials`; with `NODE_ENV=production` → `… version 1 is the public development key; refused in
  production`, exit 1.

## Test results (real outputs, counts)
2026-11-27 ~14:40 UTC, this branch:
```
pnpm lint       → eslint . --max-warnings=0 (no findings)
pnpm typecheck  → no errors
pnpm test       → Tests 99 passed (99)
pnpm build      → apps/web build: Done (packages/vault/dist built)
pnpm api:check  → api:check: openapi.json and src/schema.ts are current
pnpm test:int   → Tests 66 passed (66)
dt-db latest    → up 0001…0005_credentials: Success
dist CLI status → dt-vault: loaded key versions 1; active 1 / dt-vault: no credentials
  NODE_ENV=production → dt-vault: vault key file: version 1 is the public development key; refused in production (exit 1)
```

After review fixes and the merge of `origin/dev` (2026-11-27 ~14:31 UTC): lint clean, typecheck no errors,
`pnpm test` `Tests 126 passed (126)`, build Done, `api:check` current, `pnpm test:int` `Tests 93 passed (93)` (counts
include stream B's TASK-008 tests).

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. AAD empty in seal and open → unit `× fails on any tampered part, a wrong context, …`, `× rewrap moves the data key
   …` (`Tests 2 failed | 8 passed (10)`); int `× sealed values swapped between rows do not open`
   (`Tests 1 failed | 9 passed (10)`) → restored → 10 / 10 passed.
2. Tenant filter removed from `readCredential` → `× another tenant cannot read, replace or delete it, and the row stays
   intact`, `Tests 1 failed | 9 passed (10)` → restored → 10 passed.
3. Dev-key refusal disabled → `× refuses the committed development key in production only`, `× loadKeyRing needs
   DT_VAULT_KEYS_FILE …`, `Tests 2 failed | 8 passed (10)` → restored → 10 passed.

## NOT RUN (item — reason)
- Rotation on prod — no key file or credential exists there yet (TASK-007).

## Docs updated
`vault.md`, `database.md`, `monorepo.md`, technical `README.md`, ADR-024.

## Review round 1 (fresh-context high-tier security review: 0 bugs, 2 risks, 5 nits)
| # | Finding | Action |
|---|---|---|
| 1 | risk: the secret's AAD was untested (DEK AAD rejected everything first); break 1 hid it | test with a hand-built value whose DEK unwraps but whose secret AAD differs; break: secret AAD empty → `× the secret's own AAD binds the context …`, `Tests 1 failed \| 10 passed (11)` → restored → 11 passed |
| 2a | risk: no user-level scoping; `user_id` not bound | `CredentialRef.userId` (user id or null) filters read/replace/delete; `user_id` in the context (AAD). Tests: user B cannot read/replace/delete A's row, tenant-level vs user rows, row moved to another owner/tenant does not open. Break: filter skipped → `× user B cannot read …`, `Tests 1 failed \| 13 passed (14)` |
| 2b | risk: removing `for update` failed no test | test: rotation blocked on a row lock while a replace commits → replace not overwritten. Break: `for update` removed → `× a replace that commits while rotation waits …`, `Tests 1 failed \| 13 passed (14)` |
| 3 | nit: 32-byte check unreachable | removed (regex already fixes 32 bytes), comment |
| 4 | nit: same key under two versions accepted | refused (`version 2 has the same key as version 1`), tested |
| 5 | nit: rotation counted rows with a broken secret | rotation opens the secret first; broken ciphertext reported (test). Break: open skipped → `× reports rows it cannot open …`, `Tests 1 failed \| 13 passed (14)` |
| 6 | nit: zeroization partial | documented as best effort in `vault.md` |
| 7 | nit: test gaps | added: ciphertext < 16 bytes, DEK tag byte, tenant move, CLI failure path (exit 1, id only), EISDIR |

Merged `origin/dev` (stream B's `0004_folders`): migration renamed `0004_credentials` → `0005_credentials`; the migrate and
CLI tests now derive names from the registry (B's version kept); local stack reset (`pnpm env:reset`).

## Open questions / risks
- Owner step later (TASK-007): create `/opt/dt-mail/vault-keys` and keep an off-server copy; losing it loses stored
  passwords (users sign in again).
- ADR number 024 and migration 0005 are re-checked against `origin/dev` right before merge.
