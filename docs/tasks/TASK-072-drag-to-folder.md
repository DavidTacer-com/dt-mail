# TASK-072 — Drag conversations onto a folder
Depends on: TASK-067 (folders, "Premakni v", ADR-084), TASK-069 (collapsible »Moje mape«), TASK-034/TASK-045 (row and bulk actions).
Read first: docs/00-MANIFEST.md, `docs/tasks/TASK-072.feedback.md` (decisions), `apps/web/app/_lib/drag-move.ts`,
`apps/web/app/_components/ThreadList.tsx` (`startDrag`), `Sidebar.tsx` (`ViewItem`), `SidebarFolders.tsx`.

## Goal
Follow-up of TASK-067. On a desktop, drag one or more conversations from the thread list onto a folder in the sidebar to move
them: a user folder under »Moje mape«, and Prejeto, Arhiv, Koš, Neželeno where the list offers the matching action. The move
is the existing one, so the toast with "Razveljavi", the rows leaving the list and the write-back are exactly those of
"Premakni v" (user folders) and of the bulk bar (role folders).

## Scope (web only; no api, no migration, no ADR, no dependency)
- Native HTML5 drag and drop. Rows are `draggable` on a mouse or trackpad (`(hover: hover) and (pointer: fine)`) in lists with
  at least one target (not Drafts). Touch and phone: no drag (swipe stays); keyboard: "Premakni v" and the bulk actions stay.
- A selected row drags the whole selection; an unselected row only itself. Preview: "3 pogovori" (`drag.count`, sl + en).
- Targets: user folders (own mailbox only, not the folder being shown), Prejeto, Arhiv, Koš, Neželeno (the action the bulk bar
  offers in the list's view). Drafts, Sent, Starred, Snoozed, Unread are not targets. Valid targets outline on hover; refusing
  ones dim and show "not allowed" (`dropEffect: "none"`) and ignore the drop.
- A drag resting ~600 ms on the collapsed »Moje mape« heading opens it until the drag ends (stored choice kept).
- Unified inbox with several mailboxes: a mixed selection fits no user folder (like "Premakni v", which says so in a toast);
  role folders take any mix. See the feedback file.

## Decisions already made
Product decisions without the Owner: `TASK-072.feedback.md`.

## Tests
- Unit: `apps/web/app/_lib/drag-move.test.ts` (role action per view, `canDragFrom`, `dropState`: own mailbox, current folder,
  mixed mailboxes, Trash/Junk, no drag).
- E2E: `apps/web/e2e/drag-to-folder.spec.ts` (desktop: unselected row to a user folder with the toast, Razveljavi and the row
  gone, the selection, refusing and marked targets, Arhiv, the collapsed heading; mobile: rows not draggable).

## Acceptance criteria
- Dragging a row onto a user folder shows "Premaknjeno v »…«." with Razveljavi and the row leaves; Razveljavi brings it back.
- A selection moves together; an unselected row moves alone even when others are selected.
- Refusing targets are marked and the drop does nothing (no request).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, e2e green; `ci-ok` green.
