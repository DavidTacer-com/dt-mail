# TASK-023-2 — Remove a mailbox from the account
Depends on: TASK-007b/c (further mailboxes, shared addresses, ADR-035, ADR-037), TASK-012-2 (leases, ADR-029),
TASK-033 (mailbox switcher), TASK-023-1 (confirm dialog, `pending_expunges`)
Read first: docs/00-MANIFEST.md; docs/03-DECISIONS.md (ADR-029, ADR-035, ADR-037); docs/technical/accounts.md,
sync-engine.md §Running the engine, database.md; `TASK-007b.feedback.md`, `TASK-007c.feedback.md`

Part 2 of TASK-023 (core; Owner's choice, 2026-11-29). Data export (the task index's second half) is a later part and is
not built here.

## Goal
A user removes a further mailbox from the sidebar's mailbox menu ("Odstrani nabiralnik", after a confirm dialog that
names the address). Everything DT Mail stored for it goes; nothing changes on the IMAP server. The primary mailbox (the
sign-in address) cannot be removed, and the UI says why.

## Scope
### 1. API
- `DELETE /mailboxes/:id` → 204. Further mailboxes of the caller only; primary → 409 `id`/`primary_mailbox`; another
  user's or an already removed id → 404.
- One transaction: status `removing`, credential row deleted (`credential_id` null), lease row deleted, the caller's
  stored idempotency answers of `/api/v1/mailboxes*` deleted (they name the address), audit `mailbox.removed`, change
  `mailbox`/`delete`.
- Every endpoint skips `removing` mailboxes (`/mailboxes`, `/me`, `/folders`, `/views`, `/threads` and actions,
  `/identities`, drafts, attachment content); `PATCH` → 404; adding the address again → 409 `email`/`removing` until
  the purge is done.
- Migration **0027**: status `removing`, `credential_id` nullable with a check, index `changes_user_entity`.
### 2. Worker
- The owning runner stops on its next lease tick (≤ 5 s): no lease, loop stopped, IDLE closed; `removing` is never
  acquired. A refused password seen afterwards never turns `removing` into `auth_failed`.
- Maintenance loop (every worker, 10 s): `purgeMailboxData` (`@dt-mail/db`) deletes jobs, sends, pending write-backs,
  messages (locations, bodies, attachment rows), threads, folders, drafts and their change records in batches of 500,
  each its own transaction with the mailbox row `for update skip locked`; then the row, its manual server, its own
  change records (one delete record stays). Logs ids and counts only.
### 3. Web
- Sidebar mailbox menu: "Odstrani nabiralnik" for further mailboxes, confirm dialog naming the address and saying that
  the mail stays on the server and nothing can be undone in DT Mail. For the primary mailbox the entry is replaced by an
  explanation ("Prijavni nabiralnik ni mogoče odstraniti").
- After removal: the mailbox leaves the switcher at once; a mailbox scope on it falls back to All inboxes; a toast.

## Decisions already made (do not re-decide)
ADR-045 (this task). Shared addresses are separate mailboxes (ADR-037). No new dependency.

## Tests
- Integration (db, `mailbox-purge.int.test.ts`): a sweep over every uuid column of every table in `expectedColumns`
  finds no row of the removed mailbox (only its delete change record); the same user's other mailbox, another user's,
  and another account's row for the same address keep exactly the rows they had; manual server removed, preconfigured
  kept; primary refused; `keepMailbox`; locked batch skipped.
- Integration (api, `mailbox-removal.int.test.ts`): hidden everywhere at once, credential and lease gone, change and
  audit; primary 409; user B 404 and A unchanged; same address in another account untouched; idempotency answers;
  re-add 409 `removing`.
- Integration (worker, `maintenance/purge.int.test.ts`, Dovecot): with IDLE running, the loop stops and Dovecot shows no
  connection of that user within 7 s; not re-acquired; maintenance purges; the other mailbox keeps syncing; a refused
  password after the removal keeps `removing`.
- E2E: menu entry, dialog with the address, cancel, confirm request, primary explanation; screenshots + design review.
- Deliberate breaks: change records left; lost loop not stopped; status overwritten by a refused password.

## Must not touch
The IMAP server; sign-in rules (ADR-037).

## Acceptance criteria
- Removing a further mailbox hides it at once; within seconds no lease, no IMAP connection and no row of it remain.
- All checks pass; feedback with real outputs; docs updated.
