# TASK-018f — Drafts never move a thread; an untouched reply is not kept
Depends on: TASK-011 (threading, aggregates), TASK-011b (snippets), TASK-018 / 018e (composer, docked reply)
Read first: docs/03-DECISIONS.md (ADR-038, ADR-053, ADR-063), docs/technical/sync-engine.md §Threading,
docs/technical/web.md §Composer, `packages/db/src/mail-state.ts` `refreshThreads`, `apps/web/app/_lib/use-draft.ts`

## Goal
Owner on prod, 2026-12-01: right after reading a long thread (and its AI summary), the thread jumped to the top of Prejeto
with today's time (08:12), although its last received mail was a week old, and its preview became "Dne 23. nov. 2026, 15:54
je … napisal: Pozdra…", DT Mail's own reply-quote format. Threads must keep their place and preview until real mail arrives
or the user sends a reply, as in Gmail.

## Cause (verified first, reproduction test)
`apps/worker/src/threads/draft-order.int.test.ts` reproduces it end to end against Dovecot: a reply draft with only the quote
→ `draft.append` → the sync stores the `\Draft` copy from Drafts in the thread (In-Reply-To) with its INTERNALDATE (now) →
`refreshThreads` set `last_message_at = max(received_at)` and the newest snippet over all messages, drafts included. Before
the fix the test fails with `expected '2026-12-01T…' to be '2026-11-24T…'` and the snippet is "Dne 24. nov. 2026, 15:54 je Bor
Kos napisal:". The draft exists because the composer stores a reply as soon as anything changed (its To and subject are
prefilled, so the "empty message" rule never applied), also when the change was undone (typed and deleted, an AI text
inserted and undone). Opening "Odgovori" and closing it untouched stores nothing (e2e). The summary writes nothing.

## Scope
1. `refreshThreads`: `last_message_at` and `snippet` from the newest non-draft message (only drafts: the newest draft);
   new `threads.last_draft_at`; `aggregate_version` (migration 0037).
2. `GET /threads`: folder views unchanged in code (they read `last_message_at`); `view=drafts` sorts and pages by
   `coalesce(last_draft_at, last_message_at)` and returns it as `lastMessageAt`.
3. Sent replies bump the thread in every view that lists it (Poslano; Prejeto when the thread is in Inbox) — ADR-063.
4. Backfill: worker `rebuildThreadAggregates`, batched (2,000), resumable by `aggregate_version`, only threads with a
   draft recomputed, change records only for changed threads; runs in the sync cycle.
5. Composer: a fresh window equal to its starting fields is never stored; closing it discards (deletes a draft saved
   meanwhile). A window opened from a stored draft is never discarded by closing.

## Not in scope
Per-view sort times; snippet rules (the attribution line of a quote-only *sent* reply); the AI summary (TASK-028b).

## Tests
- Integration (worker, Dovecot): the reproduction above, then a Sent reply bumps the thread and becomes its snippet.
- Integration (worker): backfill in batches of 1, resumable, unchanged threads only versioned, change records only for
  changed threads, per mailbox.
- Integration (api): Prejeto order and snippet unchanged by a quote-only draft; Drafts lists by the draft time and pages by
  it; the thread view still has the draft; sending bumps Prejeto and Poslano; a drafts-only thread.
- Web e2e (`compose.spec.ts`): an untouched reply closed → no draft write; a reply typed and undone → POST, PUT, then DELETE
  on close.
- Stack E2E (`beta.spec.ts`): reply opened and closed → no Drafts copy; a reply kept as a draft syncs back and Prejeto's
  order and the row's preview are unchanged; the draft is discarded afterwards.

## Acceptance criteria
- A draft never changes the order or preview of Prejeto, Poslano, Arhiv or any folder; a sent reply does.
- Existing threads bumped by a draft are corrected by the worker after the release.
- All checks pass: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int`, `pnpm test:e2e`; stack E2E green.
