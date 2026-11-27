# TASK-030 — Account endpoints for the web (part b: me, mailboxes, folders, views, identities)
Depends on: TASK-007 (auth), stream B's folders and messages (TASK-008, TASK-009)
Read first: docs/technical/api.md, docs/technical/database.md, the coordinator's endpoint plan (stream C's list #1, #2, #3,
#11; 2026-11-27)

## Goal
The web shell (stream C) can show who is signed in with the tenant's branding, the mailboxes with their sync state, the
folder tree with counts and the unified views, and the sender identities for the composer.

Part a (TASK-030a, merged): capability URL signer. Part b: this spec. Later parts: image proxy and attachment streaming.

## Scope
- `GET /me` extended with `user` and `tenant` (public theme only: logo URL and safe design tokens).
- `GET /mailboxes`, `GET /folders?mailboxId=`, `GET /views`, `GET /identities` (`apps/api/src/account/`).
- Counts from `message_locations` (folders, role views) and `messages.flagged` (starred) until threads exist.

## Tests
- Integration: `/me` fields and theme filtering (unsafe tokens and private keys dropped); mailboxes (ok / syncing /
  error, last sync, only own); folders (counts, missing and non-selectable excluded, parent path, filter, other user's
  mailbox → 404, malformed → 400, never another user's folders); views (sum across mailboxes, starred, other users' mail
  not counted); identities (default = primary, only own); 401 without principal.
- Unit: `publicTheme` (logo schemes, token names and values, non-object input).

## Deliberate breaks
User filter on folders, mailbox ownership check, user filter on starred.

## Must not touch
`apps/web`, stream B's tables and worker code, migrations (none needed), secrets.

## Acceptance criteria
All checks green locally and in CI; generated client has the new operations; feedback written.
