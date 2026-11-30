# TASK-039 feedback — Recipient suggestions

Model tiers: stream session on the standard tier, no subagents. Synthetic data only (example.test).

## Result (real output from this session, 2026-11-30)
| Check | Result |
|---|---|
| `pnpm lint`, `pnpm typecheck`, `pnpm api:check` | clean / clean / "openapi.json and src/schema.ts are current" |
| `pnpm test` | 63 files, 779 tests pass |
| `pnpm test:int` (full stack up) | 55 files, 487 tests pass (worker contacts 15, api contacts 13) |
| `pnpm test:e2e` | 425 passed, 171 skipped (screenshots, stack), desktop + mobile; `recipient-suggest.spec.ts` 26/26 |
| `pnpm test:load:contacts` | api: 780 requests p50 10.2 ms, p95 18.4 ms, worst shape p95 25.5 ms (budget 50); worker backfill of 70 000 messages: 140 batches, 16.2 s, batch max 188 ms |

Load fixture: 13 319 contact rows (8 315 addresses) for the user, next to another user's. The api load test writes the contacts
the worker would derive (as the search load test writes documents); the worker load test runs the real `indexContacts` on 70 000 messages.
`pnpm test:e2e:stack` (real IMAP/SMTP) was not run in this session.

## Found on the way
- First version: p95 128 ms for 2-letter queries. A 30-way regex in SQL cost 210 ms per 8 000 addresses, and ordered
  `array_agg` for names was slow → automated filter in code, names fetched only for the returned rows (now ≤ 26 ms).
- Mid-word match bug (`kova` did not find `Žan Kovač`): caught by the integration test.
- Role change: Za/Kp/Skp inputs are now `combobox`; existing e2e (compose, send, send-reliability, screenshots, stack beta) updated
  from `textbox` to `combobox`. Other streams' new specs that look up Za by `textbox` must change the same way.

## Decisions / limits (ADR-055)
Derived table per (mailbox, address); counts are history (not reduced on delete); Sent copy deduplicated by Message-ID (millisecond race
possible); no `List-Unsubscribe` stored so bulk senders are caught by address only; no way yet to remove a contact.
Design review: `docs/tasks/TASK-039/design-review.md` (self-review, one round of fixes).
