# TASK-013c — Missing Trash, Archive or Junk: created on first use (hotfix)
Depends on: TASK-013-2 (moves), TASK-012c (own writes), TASK-007b (further mailboxes), TASK-034 (hover Delete).
Read first: docs/03-DECISIONS.md (ADR-031, ADR-033, ADR-047), docs/technical/api.md §Thread and message actions,
docs/technical/sync-engine.md §Moves.

## Goal
Owner on prod, 2026-11-29: in a mailbox added through "Dodaj nabiralnik" on `mail.datavallis.com`, Delete from the hover
action fails with "Dejanje ni uspelo. Poskusite znova."; it works in his older mailboxes. Delete, Archive and Spam must
work in a mailbox that has only INBOX, as in Gmail and Outlook, and a failure must say why.

## Root cause (confirmed by a test)
A freshly created mailbox there has only INBOX (the server creates role folders on demand). `applyMove` found no folder
with role `trash` and answered 409 `conflict` / `no_trash_folder`; the web showed its generic toast for every error.
Archive (`no_archive_folder`) and Spam (`no_junk_folder`) failed the same way.

## Scope
1. API: a missing Trash, Archive or Junk row is created in the action's transaction (`folders.server_create =
   'pending'`), the move proceeds locally. One row for concurrent actions (lock). Name by the server's convention.
2. Worker: `writeback.moves` creates pending folders on the server before the MOVE (namespace prefix, CREATE-SPECIAL-USE,
   ALREADYEXISTS = success). A refused CREATE: the moves go back, the messages stay where they are on the server, the
   next action answers 409 `<role>_folder_not_created`.
3. Folder discovery and the envelope sync respect pending and refused rows.
4. Web: known error codes → specific toasts (sl, en); the generic one only for unknown errors.
5. Local Dovecot: users of `inboxonly.dt-mail.test` have only INBOX.

## Decisions already made (do not re-decide)
- IMAP is the source of truth (ADR-002); untrash needs only the Inbox and stays as it is. Migration 0029, ADR-047.
  No new dependency. Small, separately released hotfix.

## Tests
- Integration (api + worker + Dovecot): INBOX-only mailbox → trash/archive/spam create the folder on the server and
  move the message; a second action reuses it; concurrent actions create one; ALREADYEXISTS; the server's naming
  convention; a refused CREATE (real `NO [CANNOT]`) leaves the message in INBOX and the next action gets 409
  `trash_folder_not_created`.
- API integration: pending row, change records, the 10-minute refusal window, role-less folder of that name, untrash.
- Unit: CREATE-SPECIAL-USE command, USEATTR fallback, ALREADYEXISTS, namespace prefix; `actionErrorKey`.
- Web E2E (mock api): hover Delete with a refused Trash shows the specific toast. Stack E2E: a further mailbox with
  only INBOX, hover Delete, Trash appears on the server with the message.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `infra/prod/**`, prod and servers.

## Acceptance criteria
- The reproduction fails before the fix (409) and passes after; all repo checks and CI green.
- ADR-047, `api.md`, `sync-engine.md`, `database.md`, `web.md`, `local-environment.md` describe the behaviour.
