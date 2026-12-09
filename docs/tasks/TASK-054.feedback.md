# TASK-054 feedback
Status: DONE locally (pending CI `ci-ok` and review)

## Models used
Lead only (no subagents).

## What I implemented
- New `DraftBadge` component (red outline + word, `text-danger`/`border-danger` tokens).
- `MessageCard`: badge in the folded row and in the open header; the grey "Osnutek" chip under the header removed (the badge replaces it).
- `ThreadList`: badge before the subject when `draftCount > 0`; the sub-row draft badge uses the component (`data-badge="draft"` kept).
- No API change: `draftCount` was already in the thread summary and scoped to the caller's own mailbox.

## Proof
- `pnpm lint` clean; web `tsc --noEmit` clean.
- `playwright test e2e/draft-badges.spec.ts e2e/threads-in-list.spec.ts e2e/compose.spec.ts e2e/drafts-discard.spec.ts`
  (desktop + mobile): 62 passed, 12 skipped, plus the 4 new-spec cases I then rewrote (the "Strni vse" button keeps the newest
  open, so the first draft of the spec was wrong); final run of `draft-badges.spec.ts`: 6 passed.
- Screenshots in `docs/tasks/TASK-054/` (`before-*` / `after-*`, desktop and phone, light and dark; `-collapsed` = every
  message folded, `-expanded` = draft open). Fixture mail only.

## Deviations
- No pencil icon (the word and outline are enough).
- Fixture conversation is the 3-message one with the newest message turned into a draft.
