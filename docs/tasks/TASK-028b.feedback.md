# TASK-028b feedback — the thread summary stays
Status: DONE (Built). ADR-065, migration 0038 (after TASK-018f's 0037).

Model tier: stream B9 lead on the high tier, no subagents. Synthetic data only (example.test, invented Slovenian text, fake
keys `sk-ant-fake-valid-…`); no test reaches a provider.

## Cause
The summary lived only in the thread view's component state (`ThreadView` `summary` + `useAiStream`): another thread or a
reload dropped it, and nothing was stored server-side.

## What I implemented
- Migration `0038_ai_summaries`; `AiSummariesTable` in the schema and `expectedColumns`.
- `apps/api/src/ai/summaries.ts`: `storeOnDone` (upsert before `done` goes out; nothing on stop, error, refusal or empty
  text; a store failure logs `ai_summary_store_failed` with the error class only), `storedSummary` (caller's own row,
  thread via `threadOf` → 404 foreign; `newMessages` = non-draft messages after the covered one in (received_at, id) order,
  or after `created_at` when that message is gone), `deleteSummaries`.
- `POST /ai/summarize` stores; `GET /ai/summary?threadId` (`SummaryResponseDto`, no model/provider, `no-store`).
- AI off: `PUT /ai/settings` deletes the user's summaries in the same transaction when the effective mode ends `off`
  (chosen, or the last own key removed). Mailbox purge (removal and paused, TASK-023) deletes a mailbox's rows before its
  threads; the thread FK cascades for single threads; user and mailbox FKs cascade.
- Web: `api.aiSummary` (live, fake), `["ai","summary",id]` query in `ThreadView`; `SummaryPanel` shows the stored summary
  ("Povzetek z dne …"), the stale line "Na voljo so nova sporočila — Osveži povzetek", copy, omitted note; collapsed state in
  `localStorage` `dt.summary.open` (try/catch); "Povzetek" toggles the panel (stored → shown without a call; none → asks);
  the asked state resets with the thread id so coming back never re-asks; the panel is keyed by thread.
- i18n: `assist.summary.storedAt`, `.stale`, `.refresh` (sl, en). Generated client updated.

## Deviations from the brief (and why)
- `omitted_blocks` is stored too, so a reopened summary of a long thread still says it covers the newer messages only.
- "Povzetek" in the toolbar now toggles the panel instead of always asking again; a new summary over a stored one is asked
  from the panel ("Ponovno ustvari", "Osveži povzetek"), so a stray click never spends tokens.
- `newMessages` (a count) instead of a boolean `stale`, for a future "2 novi sporočili".

## New dependencies
None.

## Test results (this session, 2026-12-01)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` current.
- `pnpm test` → `Test Files 77 passed (77)`, `Tests 945 passed (945)`.
- `vitest run --config vitest.int.config.ts apps/api/src/ai packages/db apps/worker/src/maintenance apps/api/src/account` →
  `Test Files 22 passed (22)`, `Tests 188 passed (188)` (new `summaries.int.test.ts`: 5).
- Web e2e `ai-assist.spec.ts` desktop + mobile → `16 passed` (2 new tests × 2 projects); `thread-view.spec.ts` desktop passed.

- After rebasing on dev (#150, #152, #149 merged; ADR renumbered 064 → 065 because B10's #151 takes 064): `pnpm test` →
  `78 passed`, `952 passed`; int `apps/api/src/ai packages/db apps/worker/src/maintenance apps/api/src/account
  apps/api/src/mail` → `27 passed`, `243 passed`; e2e `ai-assist`, `assistant`, `thread-view`, `ai-settings` (desktop +
  mobile) → `58 passed`; `pnpm api:check` current.

## Deliberate breaks
1. `storedSummary` without the `user_id` filter → `× user B never sees or reads A's summary …` · `1 failed | 4 passed` →
   restored → `5 passed`.
2. No delete on AI off → `× turning AI off deletes the user's summaries …` · `1 failed | 4 passed` → restored → `5 passed`.
3. Web: panel only when asked (stored ignored) → `✘ a finished summary stays …`, `✘ newer mail than the stored summary …`
   (`2 failed`) → restored, rebuilt → pass.

## NOT RUN
- Live provider call (no key in this session; the summary prompt is unchanged).

## Docs updated
ADR-065; `docs/technical/ai.md` (pieces, §Features, tests); `api.md` (§AI); `database.md` (0038); `web.md` (§AI summary);
this spec.

## Open questions / risks
- Turning AI off deletes stored summaries; turning it on again starts empty (recorded in ADR-065).
