# TASK-075 — Icon for a conversation back from snooze
Depends on: TASK-059 (snooze, ADR-078)
Read first: docs/00-MANIFEST.md, ADR-078, `mail.queries.ts` (`extrasOf`), `ThreadList.tsx` (Row), `ThreadView.tsx`, `Tooltip.tsx`

## Goal
A woken conversation sits on top of the Inbox sorted by its wake time, so the list shows e.g. "08:00" for a thread whose
newest mail is days old, and nothing says why. The Owner asked for a small icon that stands out in the row, with a tooltip.

## Scope
1. **API**: `wokeAt` (ISO or null) on `ThreadSummaryDto` and `ThreadDetailDto`, set only while it explains the position,
   i.e. the exact condition of the Inbox order `greatest(last_message_at, woke_at)`: `woke_at` is later than
   `last_message_at`, the thread is not snoozed again, and it has a message in the mailbox's live Inbox folder. Computed in
   `extrasOf` (one more column of the existing per-page query). OpenAPI and api-client regenerated. No migration.
2. **Web**: `WokeMark` (clock in the brand colour, tooltip "Vrnjeno iz odloženega · pon., 21. dec., 08:00" / "Back from
   snooze · Mon, Dec 21, 08:00", same label as `aria-label`) next to the date in the row; in the open conversation a line
   with the icon and the same text under the subject (visible text, so it works on a phone). Fake api and e2e mock follow.
3. **i18n**: `snooze.woke` in sl and en.

## Decisions
- No tap-to-show on touch: the shared Tooltip never shows on touch (TASK-034); the icon has the label and the open
  conversation has the visible line.
- The Unread view lists by message time, but a woken thread there still shows the mark (the thread-level condition decides, not the view).
- No new ADR: ADR-078's ordering is unchanged, this only exposes it.

## Tests
- Integration (api): never snoozed → null; woken → wake time in list and detail; newer mail than the wake → null; snoozed again
  → null; unsnooze → time of now; trash → null.
- Unit (web): the fixture store sets `wokeAt` on wake and unsnooze, clears it on a new snooze or when it leaves the Inbox.
- E2E (desktop + mobile): mark with its label on the woken row only, tooltip on hover (desktop), line in the open conversation.

## Acceptance criteria
`pnpm lint`, `typecheck`, `test`, `test:int`, `api:check`, `build`, e2e green; feedback written.
