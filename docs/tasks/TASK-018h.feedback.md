# TASK-018h feedback — Delete in Osnutki discards the draft only

## Models used (part — tier — subagent yes/no)
Plan, API, web, tests, docs — high — no subagent (hotfix, one session, stream B10).

## Pipeline (CI duration, deploy duration, runs triggered)
See the PR's `ci-ok` run. No deploy (dev is not deployed; prod with the next release PR).

## What I implemented
- Cause confirmed: in Drafts the web sent `trash`; the api's `trash` takes every location but Drafts, so the
  conversation's received mail went to Trash and the draft stayed (row back on the next refetch).
- API: thread action `discardDrafts` (draft locations only, local expunge + `writeback.expunge`, own draft rows deleted
  with `draft.remove` and a change record, 409 while sending, no undo); optional `view` with a 400 `not_in_drafts` guard
  for every move taken in Drafts.
- Web: `deleteAction(view)`; in Drafts hover/bulk/toolbar/Backspace-Delete discard after a confirm dialog; no Archive,
  Spam or Move there; every action sends its view.
- ADR-064 (confirm dialog instead of undo, the guard, the old-client limit).
- Coordinator addition: an integration matrix of thread actions × views (`action-matrix.int.test.ts`, 70 cells). It
  found one more wrong combination, fixed here: `move` to a folder took a message already in Trash (or Junk) out of it
  with the conversation, in every view. A move now leaves Trash and Junk copies, like Sent and Drafts.
- Renamed from TASK-018g to TASK-018h (018g was taken by stream B9, #152).

## Files changed (path — why)
- `apps/api/src/mail/actions.dto.ts` — `discardDrafts`, `view`.
- `apps/api/src/mail/actions.service.ts` — the guard, `discardDrafts`, `expunge` takes a rows hook (lock order).
- `apps/api/src/mail/threads.controller.ts` — passes `view`.
- `apps/api/src/mail/discard-drafts.int.test.ts` — new integration tests.
- `apps/api/src/mail/action-matrix.int.test.ts` — actions × views matrix (coordinator's request).
- `packages/api-client/*` — regenerated.
- `apps/web/app/_lib/api/{threads,types,live,fixtures}.ts` — action, `isFinal`, `staysInView`, view in the request, fake store.
- `apps/web/app/_lib/thread-actions.ts` — `deleteAction`, Drafts actions, view sent, `sending` error text.
- `apps/web/app/_components/ThreadList.tsx`, `ThreadView.tsx` — confirm, hover, bulk, keys, toolbar.
- `apps/web/app/_components/ConfirmDialog.tsx` — a late `close` event no longer shuts a dialog asked for again.
- `packages/i18n/src/{sl,en}.json` — texts.
- `apps/web/e2e/drafts-discard.spec.ts` (new), `e2e/mock-api.ts` (guard, `view`), `e2e/delete-forever.spec.ts` (bodies
  now carry `view`), `e2e-stack/beta.spec.ts` (IMAP test); unit tests in `threads.test.ts`, `thread-actions.test.ts`.
- Docs: this file, the spec, ADR-064, `technical/api.md`, `technical/web.md`, `technical/sync-engine.md`.

## Deviations from the task (and why)
- "Undo toast where feasible; otherwise a confirm dialog": confirm dialog chosen (ADR-064): the IMAP copy is expunged
  within seconds, an undo would need a second write path that rebuilds and re-appends the draft.
- "Only draft locations selected" guard: thread actions select threads, not locations, so the api cannot see that the
  user meant the draft. The guard is the explicit `view`; `discardDrafts` is the only path that removes drafts. A client
  loaded before this release sends no view and still sends `trash` from Drafts until it reloads (ADR-064 consequence).

## New dependencies
None. No migration.

## How to verify (command — expected result)
- `pnpm test:int -- apps/api/src/mail/discard-drafts.int.test.ts` — 7 passed.
- `pnpm --filter @dt-mail/web exec playwright test e2e/drafts-discard.spec.ts --project=desktop` — 3 passed.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack` — all passed, including the discard test.

## Test results (real outputs, counts)
All from this session, 2026-12-01:
- `vitest run --config vitest.int.config.ts apps/api/src/mail/discard-drafts.int.test.ts` → `Test Files 1 passed (1) /
  Tests 7 passed (7)`.
- Related integration suites (`apps/api/src/mail`, `apps/api/src/drafts`, worker `drafts.int.test.ts`,
  `expunge.int.test.ts`) → `Test Files 10 passed (10) / Tests 100 passed (100)`, 45.7 s.
- `vitest run` (unit, whole repo) → `Test Files 77 passed (77) / Tests 948 passed (948)`.
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` → "openapi.json and src/schema.ts are current".
- E2E mock, desktop, whole suite (before the ConfirmDialog fix) → 335 passed, 84 skipped, 1 failed: the new Backspace
  test (see "Found on the way"). After the fix: `drafts-discard.spec.ts` + `delete-forever.spec.ts`, `--repeat-each=3`,
  8 rounds → 8 × "48 passed".
- Stack E2E (`STACK_E2E_RESET=1 pnpm test:e2e:stack`, real Dovecot + worker) → `13 passed (2.6m)`, including "discard a
  reply draft from Osnutki (TASK-018h): the IMAP Drafts copy goes, the INBOX message stays". A first run failed that
  test: the reply was made on bob's "Weekly notes" (All inboxes lists it first once bob's mailbox is added by an
  earlier test), so the test now checks the mailbox that holds the draft.

- Matrix (`action-matrix.int.test.ts`): actions trash, archive, spam, move, untrash, notSpam, discardDrafts × views inbox,
  drafts, sent, trash, junk, starred, unread, a domain group, All inboxes and the assistant (no view); fixture threads
  Inbox + Sent + Drafts, Inbox + Trash and Junk + Sent in one request. Before the move fix (60 cells, without notSpam and
  Junk + Sent): `Tests 7 failed | 53 passed (60)` (every
  `move` cell; `B: ["Work*", "Work*"]` instead of `["Work*", "Trash"]`). After: with the other mail and drafts suites
  `Test Files 9 passed (9) / Tests 144 passed (144)`. With notSpam and the Junk + Sent thread added and B9's #150 merged
  (migration 0037 applied locally): matrix `Tests 70 passed (70)`; mail + drafts suites `Test Files 10 passed (10) /
  Tests 156 passed (156)`; unit `Tests 955 passed (955)`; e2e (drafts-discard, message-actions, delete-forever, compose,
  threads) `60 passed, 3 skipped`.

## Found on the way
`ConfirmDialog` dropped a dialog asked for right after Cancel: the native `close` event arrives a task later and closed
the new one. Seen as a flaky Backspace → Cancel → Delete in the new e2e (1 in ~12 runs under load). Fixed: a `close`
event while the dialog is open again is ignored (and the older opener's mark is released when it opens).

## Deliberate breaks
1. API guard off (`if (false && view === "drafts" …)`) → `× moves taken in Drafts are refused with 400 …`,
   `AssertionError: trash: expected 200 to be 400`, `Tests 1 failed | 6 passed (7)`. Restored → `7 passed (7)`.
2. Discard filter widened to the Inbox (`eb("f.special_use", "=", "inbox")` added) → 3 failed (the prod-bug case, the
   foreign-draft case, "a thread without drafts"). Restored → `7 passed (7)`.
3. Web: `deleteAction("drafts")` back to `trash` and the Drafts bulk actions back to the default → all 3 tests of
   `drafts-discard.spec.ts` failed (`expect(received).toEqual(expected)`, "element(s) not found"). Restored → 3 passed.

## NOT RUN
- Mobile e2e project for the new spec: skipped by design (hover, keys and the side-by-side toolbar are desktop features).
- The whole mock e2e suite was not re-run after the one-line ConfirmDialog change; its users (delete forever, empty
  Trash) ran 8 × 3 times green, CI runs the rest.

## Docs updated
`docs/tasks/TASK-018h-drafts-delete.md`, ADR-064 in `docs/03-DECISIONS.md`, `docs/technical/api.md`,
`docs/technical/web.md`, `docs/technical/sync-engine.md`. HANDOFF and the task index stay with the coordinator.

## Open questions / risks
- Old open tabs (loaded before the release) still send `trash` from Osnutki until reloaded.
- A draft of *another* user attached to the same mailbox (ADR-037) loses its IMAP copy on discard but keeps its own row;
  that user's next autosave appends it again. Rare; not handled.

## Suggested commit message
fix: delete in Drafts discards the draft only, never moves the conversation (TASK-018h)
