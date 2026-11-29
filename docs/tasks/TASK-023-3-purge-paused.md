# TASK-023-3 — Purge the cache of paused attachments after 7 days
Depends on: TASK-023-2 (`purgeMailboxData`, maintenance loop), TASK-007c (shared addresses, ADR-037), TASK-033-2
(new-password dialog)
Read first: docs/00-MANIFEST.md; docs/03-DECISIONS.md (ADR-012, ADR-037, ADR-043); docs/HANDOFF.md (Owner decision
2026-11-28); docs/technical/accounts.md; `TASK-007c.feedback.md`

Part 3 of TASK-023 (Owner's choice, 2026-11-29).

## Goal
A further mailbox attached with a password that later changed (the attachment pauses, `syncState: error`) does not keep
its cached copy of somebody's mail forever: after 7 days paused, its cache is deleted. The mailbox stays in the account
with "Potrebno je novo geslo"; a new password resyncs it.

## Scope
- Migration **0027**: `mailboxes.paused_at`, `mailboxes.cache_purged_at`, partial index `mailboxes_paused`. Rows already
  paused count from the migration.
- Worker: every place that pauses a mailbox (sync runner, mail job runner: IMAP login and SMTP AUTH refused) sets
  `paused_at`, only for an `active` row. `PATCH /mailboxes/:id` with a new password and sign-in clear both columns.
- Worker maintenance (hourly): `purgePausedMailboxes` → `purgeMailboxData(id, { keepMailbox: true })` for non-primary
  mailboxes paused ≥ 7 days and not purged yet; logs ids and counts only. Same deletion code as TASK-023-2.
- `purgeMailboxData` with `keepMailbox`: each batch requires `auth_failed` (a new password stops it); the folders' sync
  state is reset and `cache_purged_at` set first; the row, credential and server stay.
- API: `MailboxDto.cachePurged`. Web: the new-password dialog adds a line when the cache was purged; the switcher keeps
  "Potrebno je novo geslo".

## Decisions already made (do not re-decide)
Owner 2026-11-28: purge after 7 days; never primaries. ADR-043 (deletion code), ADR-044 (this task).

## Tests
- Integration (worker, Dovecot): a refused password sets `paused_at`; a 7-day pause is purged (row, credential, server
  kept, `cache_purged_at` set), a 6-day pause, an active mailbox, a 30-day-paused primary and another account's row for
  the same login keep everything; counts-only log; a second pass purges nothing; after the new password the sync fetches
  everything again; a mailbox resumed before the first batch is not purged.
- Integration (api): `cachePurged` in `GET /mailboxes`; `PATCH` with the password clears both columns.
- E2E: the new-password dialog shows the purge line only for a purged mailbox.
- Deliberate breaks: no status guard in the batches; no primary filter.

## Must not touch
Sign-in rules (ADR-037), the IMAP server (nothing is sent to it).

## Acceptance criteria
- Paused 7 days → no mail rows left, mailbox listed with "Potrebno je novo geslo"; new password → mail back.
- All checks pass; feedback with real outputs; docs updated.
