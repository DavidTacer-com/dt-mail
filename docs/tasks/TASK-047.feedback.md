# TASK-047 feedback
Status: DONE (pending CI `ci-ok` and review)

## Models used
Lead only (no subagents), standard tier.

## What I implemented
- `send.ts`: `useSends.accepted` (drafts whose send the api accepted; `forget` on undo); `SendTracker.tsx` forgets on a failed/cancelled outcome.
- `ThreadView.tsx`: a conversation holding only an accepted draft (or answering 404 after it) closes to its list via `onClose`
  (phone: list; wide: empty reading pane). 404 = calm `role=status` "Pogovor ni več na voljo" + "Nazaj na seznam". Other failures =
  red alert "Pogovora ni bilo mogoče naložiti." + "Poskusi znova". A reply thread that still exists stays open.
- i18n: `read.gone.title/body`, `read.loadError` (sl, en); `read.notFound` removed.
- Mock: `ThreadStore.addDraftThread` / `dropDraftThreads` (a new-message draft is its own conversation, gone once sent).

## Files changed
ThreadView.tsx, SendTracker.tsx, send.ts, fixtures.ts, sl.json, en.json, e2e: send-from-drafts.spec.ts (new),
send-from-drafts-shots.spec.ts (new, skipped without `SHOTS_DIR`), thread-view.spec.ts, mock-api.ts; docs (web.md, this task).

## Deviations
None. Decision noted: closing happens only for a conversation made of drafts alone; a reply thread that still exists is left open.
No migration, no ADR, as asked.

## New dependencies
None.

## Screenshots (docs/tasks/TASK-047/, synthetic fixtures only)
`before-*` (old code, red "Pogovora ni bilo mogoče najti." behind the toast) and `after-*` (Osnutki list behind the toast), for
`{phone,desktop}-{light,dark}-sent-from-drafts.png`.

## Test results (this session)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm test`: 86 files, 1062 tests passed.
- New spec `send-from-drafts.spec.ts`: 10/10 passed (desktop + mobile).
- Full Playwright, desktop + mobile: 690 passed, 279 skipped, 1 failed: `signature.spec.ts:97` (mobile, preview `strong`). Re-run
  alone on this branch: 1 fail, then 2 passes; on plain `origin/dev`: 10/10 passed once. Unrelated area (signature preview),
  treated as a flake; reported, not hidden.

## Deliberate break
Old product code (ThreadView/send/SendTracker/i18n stashed), new specs: 8 of 10 failed (new-message send still shows `thread=` and the red
error; undo, 404 and 500 wording); the reply case passes on both, as intended. Restored: 10/10 passed.

## NOT RUN
Real iPhone / real api: the real api's 404 for the sent draft's conversation is inferred from the Owner's report, covered through the mock.
