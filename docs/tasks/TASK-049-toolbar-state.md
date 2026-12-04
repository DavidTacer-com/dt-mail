# TASK-049 — Open-thread toolbar shows its state
Depends on: TASK-016 (thread view), TASK-034c (row star)
Read first: docs/00-MANIFEST.md, `apps/web/app/_components/ThreadView.tsx` (`ActionButton`), `ThreadList.tsx` (starred mark)

## Goal
Owner (2026-12-04): with a mail open, the toolbar's star looks the same whether the thread is starred or not once the
window is narrow and the buttons collapse to icons. Wide, the text "Odstrani zvezdico" gives it away; narrow, nothing does.

## Scope (web UI only, no API, no migration, no ADR)
1. The star button states itself at every width: starred → `aria-pressed="true"`, filled icon in the list's star colour,
   label and tooltip "Odstrani zvezdico"; not starred → `aria-pressed="false"`, outline icon, "Dodaj zvezdico". Same in the
   text layout (filled icon next to the label).
2. Audit of the other toolbar buttons: archive/move, delete, mark unread are actions (they take the conversation out or
   close it), not toggles, so they keep no pressed state; the AI summary button already has `aria-pressed`. No change.

## Decisions already made
- The label switches with the state (as on the list's hover bar) in addition to `aria-pressed`, as the Owner asked.

## Tests
- E2E `toolbar-state.spec.ts`: starred thread at wide / narrow / tablet (desktop) and phone (mobile): the star is pressed,
  filled, the list's star colour, text only at wide, tooltip at narrow; toggle → outline, not pressed, "Dodaj zvezdico";
  toggle back. Unstarred start. Mark unread has no `aria-pressed`.
- Proof screenshots: `toolbar-state-shots.spec.ts` (`SHOTS_DIR=… SHOTS_PREFIX=before|after`), skipped otherwise.

## Must not touch
API, worker, migrations, HANDOFF, the task index.

## Acceptance criteria
- Icon-only star of a starred thread is visibly filled and pressed; unstarred is outline.
- `pnpm lint`, `pnpm typecheck`, the full desktop + mobile e2e suite pass.
