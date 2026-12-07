# TASK-049b — Open-thread toolbar polish
Depends on: TASK-049 (star state), TASK-051 (close X)
Read first: `apps/web/app/_components/ThreadView.tsx` (`ActionButton`, toolbar), `docs/tasks/TASK-049.feedback.md`

## Goal
Owner (2026-12-07): "ta del z zvezdico je malo grdo grafično narejen". At a medium pane "Označi kot neprebrano" and
"Odstrani zvezdico" wrapped onto two lines, the icon sat far from its label, and the starred label was yellow. At a wide
pane the same two buttons had icon and label pulled apart. He named "Označi kot neprebrano" too, not only the star.

## Scope (web UI only; no API, migration or ADR)
1. Every toolbar button is one tight inline group: icon + label, same gap, `whitespace-nowrap`, never shrinking.
2. Starred: only the icon is yellow and filled; the label keeps the normal toolbar colour.
3. Labels drop to icon-only (tooltip + accessible name kept) by the toolbar's own width via a container query:
   lower-priority first (Označi kot neprebrano, star at <780px), then Povzetek (<560px), then Arhiviraj/Izbriši (<520px).
   The close X stays at the far right.
4. Tooltips now show at every width (they were hidden on wide screens only because the label was visible).

## Tests
- E2E `toolbar-polish.spec.ts`: a pane wide enough for all labels: each button is one line high, label next to its icon,
  starred = filled yellow icon + neutral label; the assistant panel open narrows the pane: low-priority labels drop first,
  primary keep text, X at the right. `toolbar-state.spec.ts` updated (icon colour). Proof shots: `toolbar-polish-shots.spec.ts`.
