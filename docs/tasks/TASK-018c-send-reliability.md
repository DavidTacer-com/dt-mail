# TASK-018c — Send reliability: "sent" only after the api accepted it (hotfix)
Depends on: TASK-018 (composer, autosave), TASK-018b (send + undo, ADR-032), TASK-019 (send api, outbox), TASK-004b-2
(Idempotency-Key, 120 s in-progress lease)
Read first: docs/technical/web.md §Send and undo; docs/technical/api.md §Send, §Idempotency; ADR-032

## Goal
Owner on prod, 2026-11-29: the first send looked sent (the window went away, a toast showed), but nothing was sent and
`outbox` has no row for it; sending again worked. One case overlapped a deploy (api restart 18:49–18:53 UTC).
A send must never look done before the api accepted it, never lose the text, and survive a short outage by itself.

## Root cause (reproduced in e2e before the fix)
- A send request cut off inside the api (a deploy stops the process mid-request) leaves its Idempotency-Key
  `in_progress` for the 120 s lease and schedules nothing. The browser gets a 502/503 or a network error; "Pošlji" again
  reuses the key (same draft version) and the api answers 409 `idempotency_in_progress`.
- The web mapped every 409 to "sending": it showed "To sporočilo se že pošilja.", **locked** the draft (nothing more
  saved) and let the window close ("Osnutek je shranjen."). It looked sent; no outbox row existed. The Owner reopened
  the draft from Drafts (the later `draft.append` jobs) and sent it again.
- Also: a network error, 502, 503 or 5xx on the send only showed an inline error; nothing retried, so any deploy
  window turned a send into a manual retry. An autosave that failed on the way made the send refuse at once ("save").
- Autosave saw 409 `idempotency_in_progress` as a version conflict ("conflict" dialog) for the same reason.

## Scope (web only; api unchanged)
1. `withRetries` (`_lib/send.ts`): transient failures — no answer, 408, 5xx, 409 `idempotency_in_progress` — are
   retried with the **same** Idempotency-Key after 1, 2, 4, 8 s, then every 15 s, while the next attempt starts within
   `SEND_RETRY_BUDGET_MS` = 150 s (a ~1 min deploy plus the 120 s lease). Refusals (400, 404, 409 `conflict`, 422, 429)
   are not retried.
2. `sendErrorOf`: only 409 `conflict` with issue `sending`/`sent` means sending/sent (and locks); any other 409 is a
   failure.
3. Composer: the window closes, and the countdown toast and undo (the outbox id) appear, only after the send request
   succeeded. While retrying: "Pošiljanje …" on the button and "Strežnik se ne odziva. Pošiljanje se nadaljuje …" in
   the status line. A final failure keeps the window with fields, text and attachments, shows the inline reason and a
   sticky error toast "Sporočilo ni bilo poslano." with "Poskusi znova" (same key while the version is unchanged).
4. Send during autosave: the save in flight is awaited (as before); a save that failed on the way is retried with its
   own key inside the same budget before the send goes, so the send always carries the latest saved version.
5. Autosave: 409 `idempotency_in_progress` is retried like a network failure, not a conflict.

## Decisions already made (do not re-decide)
No optimistic close (ADR-051): the window stays until the api accepted. Undo token = outbox id from a 201 only (ADR-032).

## Tests
- E2E (`send-reliability.spec.ts`, both projects): network, 502, 503, 500, 409 in-progress, answer lost after the api
  scheduled it (network, 503): "Pošiljanje …", same key, exactly one outbox row; a send that keeps failing keeps text
  and attachment, error toast, no undo, "Poskusi znova" sends once; an in-progress key does not lock; send while an
  autosave is in flight and while one failed on the way. `send.spec.ts`: the two lost-answer tests follow the new rule.
- Unit (`send.test.ts`): transient classification, backoff, budget, retry/refusal, 409 mapping.
- Integration (`outbox.int.test.ts`): send behind an autosave holding the draft row, simultaneous autosave and send
  (never lost; a later save is 409), same-key retry while in progress then replay, a key left in progress claimed
  after the lease and sent once.
- Stack E2E (`beta.spec.ts`): the api schedules the send, the browser gets a 503, the retry is replayed, Mailpit has
  exactly one message.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, migrations, api behaviour.

## Allowed dependencies
None new.

## Acceptance criteria
All checks green locally and in CI; deliberate breaks in the feedback.
