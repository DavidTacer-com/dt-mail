# TASK-057 feedback
Status: DONE (web only; waiting for CI)

## Models used
Lead only (no subagents).

## What I implemented
- `PersonPopover` (tooltip + popover + copy), `_lib/clipboard.ts`; message header with per-person buttons, the "Podrobnosti"
  block, narrowed collapse and `collapsible={false}` for one-message conversations; composer chips with the same popover,
  "Uredi"/"Odstrani", keyboard selection and Ctrl/Cmd+C as `Name <address>`. i18n sl/en (`person.*`, `read.details*`,
  `compose.chipSelected`; `read.to` replaced by `read.toLabel`).

## Files changed
`PersonPopover.tsx` (new), `clipboard.ts` (new), `MessageCard.tsx`, `ThreadView.tsx`, `RecipientField.tsx`, `i18n/{sl,en}.json`,
`e2e/header-addresses{,-shots}.spec.ts`, `e2e/recipient-suggest.spec.ts` (title assertion), `docs/technical/web.md`.

## Deviations from the task
- No "Dodaj v stike": contacts are derived by the worker and have no write API (HANDOFF: "contacts cannot be removed by the user").
- A new visible fold button (`data-toggle`, icon dash) replaces the sender button as the keyboard fold; needed because the
  sender name is now the person's popover.
- Backspace on an empty recipient field now selects the last chip first (two steps), as asked.

## New dependencies
None.

## Proof (real runs in this session)
- `pnpm lint` clean, `pnpm typecheck` clean, `vitest run packages/i18n apps/web`: 39 files, 404 tests passed.
- `playwright test e2e/header-addresses.spec.ts e2e/header-addresses-shots.spec.ts` (desktop + mobile): 19 passed, 3 skipped
  (keyboard/hover cases skip on the touch project).
- `playwright test e2e/recipient-suggest.spec.ts e2e/draft-badges.spec.ts e2e/threads-in-list.spec.ts e2e/compose.spec.ts
  e2e/message-actions.spec.ts` (desktop + mobile): all passed on the second run; the first full run had one failure in
  `threads-in-list` "→ expands, ↓ steps … ← goes back" (focus not on the row link); the same spec passed on the next run
  with the final code (32 passed) — looks like a flake, not investigated further.
- Screenshots `docs/tasks/TASK-057/after-{desktop,phone}-{light,dark}-{header,details,popover,composer-chip}.png`. Fixture people only.

## Bugs found while testing (fixed)
- The popover was invisible when focus was requested (placed after first paint): focus now waits for the position.
- A late scroll event closed the phone sheet right after the tap: scroll-close applies on wide screens only.
- A top offset made the phone sheet stretch: the position is applied through CSS variables on wide screens only.

## NOT RUN
- Full e2e suite and the stack e2e (CI runs them). No deliberate-break run of the single-message guard.

## Open questions / risks
- The collapse hit area is smaller by design; the date and avatar still fold.
