# TASK-047 — Sending from Osnutki must not end in an error page
Depends on: TASK-018, 018b (send + undo), 018f/g/h (drafts in Drafts)
Read first: docs/00-MANIFEST.md, `apps/web/app/_components/ThreadView.tsx`, `SendTracker.tsx`, `apps/web/app/_lib/send.ts`

## Goal
Owner (2026-12-03, iPhone): "Grdo je to, ko pošljem osnutek izgine iz osnutkov pa zgleda kot da je nekaj narobe." A draft
opened in Osnutki and sent showed the toasts, but the page behind them said (red) "Pogovora ni bilo mogoče najti.": the
draft's conversation left the view and the open `?thread=` no longer resolved.

## Scope (web UI only, no API, no migration, no ADR)
1. After a send from a draft, a conversation open on it that holds only drafts closes to the list of its view
   (phone: the list; wide: the empty reading pane). `useSends.accepted` records drafts whose send the api accepted;
   undo, a failed or a cancelled send forgets them (the draft is back in Osnutki and opens as before).
2. 404 on the open conversation (deleted elsewhere) is a calm note "Pogovor ni več na voljo" with a way back, not an alert.
   If it follows a send from here it closes to the list instead. Other failures (network, 5xx) stay a red error, now worded
   "Pogovora ni bilo mogoče naložiti." with "Poskusi znova".
3. A reply sent from a conversation opened in Osnutki that still exists (Inbox) stays open; no not-found.

## Tests
- E2E `send-from-drafts.spec.ts` (desktop + phone): send a new-message draft from Osnutki lands on the list, no error text,
  also after the send finished; undo brings the draft back and reopens it; reply case; deleted conversation is calm; 500 is an error.
- Updated: `thread-view.spec.ts` (unknown conversation). Mock: `ThreadStore.addDraftThread` / `dropDraftThreads`.
- Proof screenshots: `send-from-drafts-shots.spec.ts` (`SHOTS_DIR`, `SHOTS_PREFIX=before|after`), skipped otherwise.

## Must not touch
API, worker, migrations, HANDOFF, the task index.

## Acceptance criteria
- Sending from Osnutki never shows an error behind the toast; undo restores the draft.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, full desktop + mobile e2e pass.
