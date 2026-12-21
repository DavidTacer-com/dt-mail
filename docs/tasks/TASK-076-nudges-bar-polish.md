# TASK-076 — Polish of the reply-reminder bar (TASK-074)
Depends on: TASK-074 (ADR-088), TASK-069 (disclosure convention).
Read first: `apps/web/app/_components/Nudges.tsx` (`NudgesBar`), `ThreadList.tsx` (reminder rows).

## Goal
Owner feedback on "Čaka na odgovor (N)": (1) the chevron pointed down when closed and up when open, so state was unclear;
(2) reminders did not stand apart from normal mail; (3) a large white focus outline stayed after a mouse click.

## Scope (web only; no api, no migration, no new dependency, no new ADR)
- Chevron as in »Moje mape«: closed → right, open → down (one down chevron rotated -90° when closed).
- Bar tinted with `bg-chip`; expanded reminder rows form one group (`data-nudge-group`, `bg-chip/40`, brand accent on the left
  edge) followed by a divider/gap (`data-nudges-end`) before the normal list. Row heights unchanged.
- Toggle: `outline-none` + `focus-visible` ring only (keyboard).

## Tests
`e2e/nudges-bar.spec.ts`: chevron state, group markers (0 collapsed / 10 expanded), divider before the first normal row,
no outline after click and an outline on keyboard focus.

## Acceptance criteria
Lint, typecheck, unit and the nudges e2e green; `ci-ok` green.
