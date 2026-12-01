# TASK-018f feedback — drafts never move a thread; an untouched reply is not kept
Status: DONE (Built). ADR-063, migration 0037.

Model tier: stream B9 lead on the high tier, no subagents (one connected fix; reproduction first).
Synthetic data only: fixture domain addresses, invented Slovenian text. No real mail, no prod.

## Confirmed cause (reproduction test first)
`apps/worker/src/threads/draft-order.int.test.ts`, run against Dovecot before the fix:
a week-old received message → a reply draft whose body is only the attribution and quote → `draft.append` → incremental
sync stores the `\Draft` copy from Drafts in the same thread (In-Reply-To) with INTERNALDATE = now → `refreshThreads`
computed `last_message_at = max(received_at)` and the newest snippet over **all** messages, drafts included.
```
AssertionError: expected '2026-12-01T07:44:07.000Z' to be '2026-11-24T07:44:06.000Z'
snippet after the sync: "Dne 24. nov. 2026, 15:54 je Bor Kos napisal:"
```
That is the prod symptom (today's time, "Dne … je … napisal: …"). The hypothesis was right about the mechanism, with one
correction: opening "Odgovori" and closing it untouched stores **nothing** (new e2e passes on the old code too). A reply is
stored as soon as anything changed, also when the change was undone (typed and deleted, an AI draft inserted and undone),
because its To and `Re:` subject are prefilled, so the "empty message" rule never applied. The summary writes nothing.

## What I implemented
- `refreshThreads` (`@dt-mail/db`): `last_message_at` / `snippet` from the newest non-draft message (only drafts → the newest
  draft); `last_draft_at`; `aggregate_version = THREAD_AGGREGATE_VERSION` (1). Migration `0037_thread_draft_order`.
- `GET /threads`: unchanged for folder views; `view=drafts` sorts, pages and reports `lastMessageAt` by
  `coalesce(last_draft_at, last_message_at)`.
- Sent replies bump the thread in every view listing it (Poslano; Prejeto when the thread is in Inbox) — Gmail; ADR-063.
- Backfill: `apps/worker/src/threads/aggregates.ts` `rebuildThreadAggregates`, in the sync cycle (≤ 5 × 2,000 threads);
  resumable by `aggregate_version`; only threads with a draft recomputed; change records only for changed threads.
- Composer: `compose.ts` `unchanged`; `useDraftSave` never stores a fresh window equal to its start; `untouched()`;
  `Composer.finish` discards such a window on close (deletes a draft saved meanwhile). A window opened from a stored draft
  is never discarded by closing.

## Deviations from the brief (and why)
- Sort time is per thread, not per view: "newest non-draft message in that view" would keep an answered thread below newer
  mail in Prejeto, while the brief asks the sent reply to bump Prejeto as Gmail does. One time per thread gives exactly that.
- Drafts view keeps showing the conversation's preview (the draft is marked by `draftCount`), sorted by the draft time.
- Participants and the message count still include the draft ("Bob Zupan, Alice Kovač 2" in the stack E2E), as in Gmail.

## New dependencies
None.

## Test results (this session, 2026-12-01)
- `pnpm lint` clean; `pnpm typecheck` clean.
- `pnpm test` → `Test Files 77 passed (77)`, `Tests 945 passed (945)` (before the `unchanged` unit test; compose.test.ts
  then `Tests 17 passed (17)`).
- Integration: `vitest run --config vitest.int.config.ts packages/db apps/worker/src/threads apps/worker/src/envelopes
  apps/worker/src/bodies apps/api/src/mail apps/api/src/search apps/worker/src/jobs/drafts.int.test.ts apps/worker/src/runner`
  → `Test Files 29 passed (29)`, `Tests 222 passed (222)`. Full `pnpm test:int`: see the PR's CI.
- New: `draft-order.int.test.ts` (worker, Dovecot) 1, `aggregates.int.test.ts` 2, `apps/api/src/mail/draft-order.int.test.ts` 2.
- Web e2e (`compose.spec.ts`, `ai-assist.spec.ts`, `send.spec.ts`, `forward.spec.ts`, desktop + mobile) → `86 passed (2.8m)`.
- Stack E2E `STACK_E2E_RESET=1 pnpm test:e2e:stack` → `13 passed (2.8m)` (first run: the new flow failed on a too strict
  row-text check — the sender line rightly shows the draft's author; now compares the time and preview line).

## Deliberate breaks
1. `refreshThreads` back to `max(received_at)` and the newest snippet with drafts →
   worker `× a quote-only reply draft synced back …`, api `× a quote-only reply draft keeps the thread's place …`,
   `× a thread of drafts only is listed by its draft …` · `Tests 3 failed (3)` → restored → `Tests 3 passed (3)`.
2. `Composer.finish` without the untouched discard → `✘ a reply typed and undone again is discarded on close` (no
   DELETE: `Expected - 4 / Received + 0`) → restored → passes.

## NOT RUN
- Deliberate break of the stack E2E flow (the worker reproduction covers the same path against Dovecot).

## Docs updated
ADR-063; `docs/technical/sync-engine.md` §Threading; `api.md` (thread list); `database.md` (0037); `web.md` (autosave);
this spec.

## Open questions / risks
- After the release the worker rewrites the affected threads once (only threads holding a draft; few per user).
- The snippet builder still keeps the attribution line "Dne … je … napisal:" of a *sent* reply with no own text (rare;
  a snippet rules change, i.e. a `SNIPPET_VERSION` bump, would rebuild every snippet).
