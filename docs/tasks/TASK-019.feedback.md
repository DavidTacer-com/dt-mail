# TASK-019 feedback
Status: BUILT — part 1 (send requests, undo, freeze, rate limits; PR #57, merged) and part 2 (worker: SMTP submit,
Sent copy, `\Answered`; this PR).

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead).
- Security review round 1 — high — yes (fresh context, read-only).

## Pipeline
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented (019-1)
- Migration `0015_outbox` (+ types, schema column list).
- `apps/api/src/drafts/outbox.{dto,service,controller}.ts`: `POST /drafts/:id/send`, `GET /outbox/:id`,
  `DELETE /outbox/:id`; drafts frozen while a send is scheduled or running (`drafts.service.ts`).
- Docs: `api.md` §Send, `database.md` §outbox, spec `TASK-019-send.md`.

## Deviations from the task (and why)
1. The per-user send rate limit is checked in the api at request time (the brief listed it with the worker): the user
   gets 429 and `Retry-After` at once instead of a failed send later.
2. Added `GET /outbox/:id` (not in the brief): the composer needs to show "sending / sent / failed" after the undo
   window.
3. Recipient and request caps besides the send count (review finding 5).

## New dependencies
None.

## Deliberate breaks (019-1)
| # | Break | Failing output |
|---|---|---|
| S1 | undo accepted after `sendAt` | `× no undo after send_at or once the worker took it`, `Tests 1 failed \| 3 passed (4)` |
| S2 | draft editable while sending | `× schedules after the undo window, freezes the draft, …`, `Tests 1 failed \| 3 passed (4)` |
| S3 | rate limit off | `× per-user rate limit with Retry-After; …`, `Tests 1 failed \| 3 passed (4)` |
| S4 | `GET /outbox/:id` without the user filter | first attempt did not apply (pattern mismatch, no change); redone → `× validation: … other users' drafts and outbox rows`, `Tests 1 failed \| 3 passed (4)` |
| S5 | the queued job not cancelled with the send | `× schedules after the undo window, …`, `Tests 1 failed \| 3 passed (4)` |
| S6 | (after review) Retry-After from the first exceeded limit only | `× recipients per hour are limited too; …; Retry-After is the longest wait`, `Tests 1 failed \| 4 passed (5)` (the first version of this test could not tell the two apart; fixed before the break) |
| S7 | (after review) recipients not limited | same test fails, `Tests 1 failed \| 4 passed (5)` |

## Review round 1 (fresh-context high-tier review: 0 bugs, 5 risks, 4 nits, 1 note)
"No bug that sends mail twice or after an undo inside this PR."
| # | Finding | Action |
|---|---|---|
| 1 | risk: a job failed by lease expiry or retries leaves the outbox row `sending` → draft frozen for good | 019-2: every terminal path of `outbox.send` (incl. the generic lease-expired failure in `claimNextJob`) moves the row to `failed` (or a sweeper) — recorded for 019-2 |
| 2 | risk: released without the worker, sends stay `scheduled` forever | not released alone: 019-1 and 019-2 go to `main` together (told the coordinator); `dev` is not deployed |
| 3 | risk: `on delete cascade` from drafts would delete send history (rate-limit bypass) | plain FK (no cascade); drafts are soft-deleted |
| 4 | risk: a `sent` draft can be sent again | 409 `issue: "sent"`; 019-2 soft-deletes the draft and queues `draft.remove` with `sent`; test |
| 5 | risk: limit counts requests, not recipients; undo loops unbounded | `recipients` column; 500/h, 2000/day recipients; 300/h, 1500/day requests incl. cancelled; tests (S7) |
| 6 | nit: Retry-After of the first exceeded limit; mixed clocks | longest wait over all exceeded limits, computed in SQL; test (S6) |
| 7 | nit: `run_after` truncated to ms below `send_at` | `send_at` stored at millisecond precision |
| 8 | nit: issue `sending` for every 409 | `expired`, `sending`, `sent`, `failed`, `cancelled`; tests |
| 9 | nit: `@Type(() => Number)` coerces `""`/`true` | removed; tests with `""`, `true`, `"5"` |
| 10 | note: a queued `draft.append` may leave a Drafts copy after sending | 019-2: queue `draft.remove` (same key, merges) when sent |

## Test results (019-1)
2026-11-27 ~18:50 UTC after the review fixes, `pnpm env:reset`: lint clean, typecheck no errors, `pnpm test`
`Tests 353 passed (353)`, build Done, `api:check` current, `pnpm test:int` `Tests 255 passed (255)`.

## NOT RUN
- The worker side (019-2).

---

# Part 2 (019-2): the worker sends

## What I implemented
- `apps/worker/src/jobs/send.ts`: `runSendJob`, `nodemailerSubmit`, `classifySmtpError`, `finishFailedSend`.
- `runner.ts`: kinds `draft.append`, `draft.remove`, `outbox.send`; send errors mapped; a terminal failure of a send
  ends its outbox row. `queue.ts`: the lease recovery does the same for sends it fails.
- `nodemailer` in the worker (fixed stack, ADR-003; already used by `@dt-mail/mail-servers` and `@dt-mail/mime`).
- Docs: `sync-engine.md` §Mail jobs (Send), spec §Tests (019-2).

## Deviations
1. The Sent copy keeps the Bcc header (the user's own copy, as other clients do); only the wire message drops it. The
   brief said "no X-DT-Draft-Id on the message you send (SMTP and the Sent copy)" — both have none.
2. Migration `0016_send_followups` (review finding 3): an interrupted submission is never repeated; such a send
   ends `failed` with `smtp_unknown` (the user decides; the message may or may not have gone out).
3. The Sent copy is always appended (Dovecot submission does not save one). Servers that save their own copy (Gmail)
   would get two — OAuth providers are post-MVP (ADR-005); a per-profile switch comes with them.

## Deliberate breaks (019-2)
| # | Break | Failing output |
|---|---|---|
| X1 | submitted again after an accepted submission | `× a retry after an accepted submission never submits again …`, `Tests 1 failed \| 6 passed (7)` |
| X2 | Bcc header on the wire | `× submits once, files the Sent copy, …`, `Tests 1 failed \| 6 passed (7)` |
| X3 | cancelled rows sent anyway | `× cancelled before the worker took it: nothing is sent`, `Tests 1 failed \| 6 passed (7)` |
| X4 | Sent copy duplicated on a retry | `× a retry after an accepted submission …`, `Tests 1 failed \| 6 passed (7)` |
| X5 | outbox left `sending` after a terminal failure | `× 5xx: failed at once, …`, `Tests 1 failed \| 6 passed (7)` |
| X6 | lease recovery leaves the outbox `sending` | `× a send whose lease expired …`, `Tests 1 failed \| 6 passed (7)` |
| X7 | draft id in the sent Message-ID | `× submits once, files the Sent copy, …`, `Tests 1 failed \| 6 passed (7)` |
Found while writing the test: Mailpit adds its own `Bcc:` line for envelope recipients to the stored raw message; the
test checks the bytes we submitted instead (captured at the submission).

More breaks after the review:
| # | Break | Failing output |
|---|---|---|
| X8 | resubmit after an unknown outcome | `× an interrupted submission (outcome unknown) is never submitted again`, `Tests 1 failed \| 8 passed (9)` |
| X9 | final-step claim check off | not caught alone: the earlier claim-scoped write (`smtp_accepted_at`) already stops that run; with both checks off → `× partial recipient refusal …; a lost claim changes nothing`, `Tests 1 failed \| 8 passed (9)` |
| X10 | sent without a missing attachment | same test fails, `Tests 1 failed \| 8 passed (9)` |
| X11 | accepted-but-failed send keeps the draft | `× a send whose lease expired …`, `Tests 1 failed \| 8 passed (9)` |
| X12 | partial refusal not recorded | `× partial recipient refusal …`, `Tests 1 failed \| 8 passed (9)` |
| X13 | refused SMTP login retried | `× 5xx: failed at once, …`, `Tests 1 failed \| 8 passed (9)` |

## Review round 1 (019-2; fresh-context high-tier review: 2 bugs, 6 risks, 4 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: final step not claim-checked: a run that lost its lease could delete the draft of a row recovery had set `failed` | every outbox write names `state = 'sending'` (`ClaimLostError`); the final transaction re-reads under lock; test (X9) |
| 2 | bug: `retryOrFail` reported `failed` after losing the claim → outbox ended while another run sends | `retryOrFail` returns `lost` on 0 rows; only `failed` ends the send |
| 3 | risk: accept not recorded (crash/DB error) → resubmission | `submit_started_at` marker (migration 0016), cleared only on definite refusals; unknown outcome → `smtp_unknown`, never resubmitted; accept write retried; tests (X8) |
| 4 | risk: accepted-then-failed send leaves the draft and its Drafts copy | `finishFailedSend` does what success does (draft deleted, `draft.remove`); test (X11) |
| 5 | risk: missing upload silently dropped | `draft_missing`, nothing sent; test (X10) |
| 6 | risk: partial RCPT refusal reported as plain sent | `partial_rejected` on the sent row; test (X12) |
| 7 | risk: auth failure deferred forever with the draft frozen | send ends `failed` (`smtp_auth`), the mailbox paused; test (X13) |
| 8 | risk: servers that file their own Sent copy get two | deviation 3 (per-profile switch with OAuth providers, ADR-005) |
| 9 | nit: TLS minimum, EHLO name, plain SMTP in prod retried | TLS ≥ 1.2, EHLO = sender domain, plain SMTP permanent; "EAUTH = no AUTH offered" stays `smtp_auth` (a profile problem the Owner sees) |
| 10 | nit: `\Answered` without known UIDVALIDITY; dropped connection hidden | locations without UIDVALIDITY skipped; a dropped connection rethrows (retried) |
| 11 | nit: case-sensitive recipient dedupe; Date differs on retry | case-insensitive; one Date (request time) for both copies and all retries |
| 12 | nit: no size check before submitting | 30 MB cap (`message_too_large`) before the submission |

## Results 019-2
- Before review (2026-11-27 ~19:00 UTC): worker jobs integration `Tests 16 passed (16)`.
- After the review fixes, first full run: lint clean, typecheck no errors, `pnpm test` `Tests 355 passed (355)`, build Done,
  `api:check` current, `pnpm test:int` `Tests 1 failed | 263 passed (264)`: `migrate.int.test.ts` — the schema column
  list had `submit_started_at` in the middle, the column is added last (a real mistake, fixed).
- Then migration renamed `0016_send_followups` with stream B2's indexes, `dev` merged (389b8bd, TASK-012-1),
  `pnpm env:reset` (~19:20 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 355 passed (355)`, build Done,
  `api:check` current, `pnpm test:int` `Tests 275 passed (275)`.

## NOT RUN (019-2)
- A real provider's SMTP (only the local Dovecot submission relaying to Mailpit, as required).
- Load or concurrency beyond the claim tests; a server that saves its own Sent copy (deviation 3).
