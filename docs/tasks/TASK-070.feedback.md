# TASK-070 feedback
Status: DONE

## Models used (part — tier — subagent yes/no)
Everything — standard — no subagents (small change, one context).

## What I implemented
- `spamAction(view)`, `SPAM_KEY`, `SPAM_ARIA` in `thread-actions.ts`.
- Reader toolbar button "Vsiljena pošta" (low priority label) through `run`; tooltip and `aria-keyshortcuts` with `!`.
- List key `!` (`spam`) in `list-keys.ts` and its handler in `ThreadList.tsx` (selection, else focused row, else open thread).
- Tooltip and `aria-keyshortcuts` on the bulk bar's spam button.
- No new strings were needed: `action.spam`, `action.notSpam` and `done.spam` exist in sl and en.

## Product decisions taken without the Owner (he is unavailable)
1. **Placement:** right after Delete, before "Premakni v": the two destructive moves sit together, as in Gmail.
2. **Icon:** the existing `junk` triangle; no new icon.
3. **Junk:** the first button is already "Ni vsiljena pošta" (the view's move), so no second one.
4. **Archive, Trash, Drafts:** no spam action, matching the bulk bar (`actionsFor`), not widening what is offered.
5. **`!` accepts Shift or not:** it is Shift+1 on most layouts, including Slovenian; layouts where `!` needs another
   modifier (AltGr) reach it as the `!` character as well, since the decision reads `key`, not the code.
6. **`!` with a selection** acts on the selection (like Delete), otherwise the focused row, otherwise the open one.
7. **No confirmation:** like the bulk bar, with Undo in the toast (spam is reversible).
8. **Search results:** the opened thread is acted on as an Inbox thread (as its other toolbar actions).

## Files changed (path — why)
- `apps/web/app/_lib/thread-actions.ts` — `spamAction`, key hint constants.
- `apps/web/app/_lib/list-keys.ts` — `!` key.
- `apps/web/app/_components/ThreadView.tsx` — toolbar button, icon map.
- `apps/web/app/_components/ThreadList.tsx` — key handler, bulk bar hint.
- `apps/web/app/_lib/list-keys.test.ts`, `thread-actions.test.ts` — unit tests.
- `apps/web/e2e/reader-spam.spec.ts` — e2e.
- `docs/tasks/TASK-070-reader-spam.md`, this file, `docs/tasks/README.md`.

## Deviations from the task (and why)
None. There is no keyboard help screen in the app, so "show it in the keyboard help" had nothing to update.

## New dependencies
None. No migration, no ADR.

## How to verify
- `pnpm lint && pnpm typecheck && pnpm test` — green.
- `cd apps/web && pnpm exec playwright test e2e/reader-spam.spec.ts --trace off` — desktop and mobile.

## Test results
- `vitest run` on list-keys and thread-actions: 2 files, 41 tests passed (before the full run).
- `playwright test e2e/reader-spam.spec.ts`: 9 passed, 1 skipped (the `!` test on the mobile project, a keyboard shortcut).
- `playwright test` on reader-spam, toolbar-polish, toolbar-state, list-keys, rules: 35 passed, 17 skipped (the first run
  also had my own test's skip syntax error, fixed).

## Deliberate breaks
Removed the `!` line in `listKey`: `list-keys.test.ts` 1 failed ("! reports spam …"), 22 passed. Restored: full `pnpm test` 110 files, 1365 tests passed; `pnpm lint` and `pnpm typecheck` clean.

## NOT RUN
- Stack e2e (`test:e2e:stack`) and integration: no api, worker or database change.

## Docs updated
Task spec, task index. No technical doc covers the list keys beyond TASK-021b's own spec.

## Open questions / risks
- On the phone the toolbar is icon-only below the container breakpoints; the spam button is one more icon there.
  The e2e checks that nothing overflows at the mobile project's width.
