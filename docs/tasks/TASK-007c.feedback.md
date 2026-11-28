# TASK-007c feedback
Status: DONE

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no
- Security review (fresh context) — high — yes

## Pipeline
Local runs; CI on the PR. No deploy.

## What I implemented
- Migration `0021_shared_addresses`: `mailboxes.is_primary` (backfilled from `users.primary_mailbox_id`), unique
  (`tenant_id`, `lower(address)`) only where `is_primary`; the per-tenant index of 0020 dropped, the per-user one kept.
- Sign-in looks only at the address's primary mailbox (`is_primary` and `users.primary_mailbox_id`), creates the
  account when there is none, sets `is_primary` on new primaries; the primary index's unique violation maps to the
  generic sign-in error (never a 500 naming the address).
- `POST /mailboxes`: no check of other accounts any more (ADR-037).
- Docs: `accounts.md`, `api.md`, `database.md`, ADR-037.

## Files changed
- `packages/db/src/migrations/0021_shared_addresses.ts`, `migrations/index.ts`, `schema.ts` — migration.
- `apps/api/src/auth/sign-in.service.ts` — primary-only lookup, `is_primary`, violation mapping.
- `apps/api/src/account/mailboxes.service.ts` — refusal removed.
- Tests: `apps/api/src/account/mailboxes.int.test.ts`, `apps/api/src/auth/sign-in.int.test.ts`,
  `apps/worker/src/runner/runner.int.test.ts`.
- Docs above, `docs/tasks/TASK-007c-shared-address.md`.

## Deviations
None. The worker needed no code change: rows are keyed by mailbox id everywhere (draft links are limited to the same row).

## New dependencies
None.

## Test results
- `pnpm lint` ok, `pnpm typecheck` 0 errors, `pnpm test` 419/419, `pnpm build` ok, `pnpm api:check` current.
- `pnpm test:int`: 38 files, 359/359 (before the review fix; api auth + account suites re-run after it: 67/67).

## Deliberate breaks
1. Sign-in lookup without the primary filter → 3 tests failed (owner blocked by an earlier attachment, secondary's
   address, existing-account rules) → restored → pass.
2. Primary index made unconditional → 4 tests failed (shared addresses refused) → restored → pass.

## Security review (fresh context) — outcome
1. MEDIUM (design consequence): anyone who knows a mailbox password can attach it silently; after a password change
   the attachment pauses but keeps its cache → **open, for the Owner**: notify the owner / show "also attached
   elsewhere", purge or lock a paused attachment's cache. Recorded in ADR-037.
2. LOW: `is_primary` / `primary_mailbox_id` divergence → fixed (sign-in requires both; violation → generic error).
3. LOW: many attachments of one login can exhaust a server's per-login connection limit → open (cap per login later),
   recorded in ADR-037 and `accounts.md`.
4. LOW, pre-existing: failed adds burn an address's sign-in budget → unchanged (same as sign-in itself).
5. NIT: users with `primary_mailbox_id` null get no primary → before the release run
   `select count(*) from users where primary_mailbox_id is null` (expected 0; asked in the release PR).

## NOT RUN
CI (runs on the PR).

## Open questions / risks
Finding 1 (Owner). Migration 0021 / ADR-037 numbers to re-check before merge.

## Suggested commit message
fix(api): an address can be one account's primary and others' further mailbox (TASK-007c)
