# TASK-054 — Mark drafts in the open conversation and in the list
Depends on: TASK-051 (collapsible messages, sub-rows)
Read first: docs/00-MANIFEST.md, `MessageCard.tsx`, `ThreadList.tsx`, `DraftBadge.tsx`

## Goal
Owner (2026-12-09, screenshot of an open 16-message conversation from Osnutki, every message folded to one line): nothing in
the folded rows shows which message is the draft.

## Scope (web only; no API, no migration, no ADR)
1. `DraftBadge`: the word "Osnutek" (en "Draft") in red outline, `--dt-color-danger` (own light and dark values), not colour alone.
2. Open conversation: the draft message shows it in its folded row (between sender "jaz" and snippet) and in its open header.
   The old grey chip under the header is replaced by it; "Nadaljuj z urejanjem" stays.
3. Thread list: a row with `draftCount > 0` shows the badge before the subject, in every view. Sub-rows of TASK-051 use the same badge.
4. Screen readers: the badge is real text, so it is read inside the folded row's button name and the list row.

## Decisions already made
- `ThreadSummary.draftCount` already exists, counts only drafts in the thread's own mailbox (the caller's), and has integration
  tests (`mail.int.test.ts`, `discard-drafts.int.test.ts`); no new field.

## Tests
- E2E `draft-badges.spec.ts`: list row with / without a draft; open conversation: badge expanded and folded (accessible name
  contains it), no badge without a draft. Existing `threads-in-list`, `compose`, `drafts-discard` re-run.
