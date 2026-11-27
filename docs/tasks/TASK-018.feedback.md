# TASK-018 feedback
Status: PART 1 BUILT — drafts and uploads API, `mail_jobs` outbox (018-1). Part 2 (MIME + worker APPEND) follows.

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead).
- Security review round 1 — high — yes (fresh context, read-only).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented
- Migration `0013_drafts`: `uploads`, `drafts`, `mail_jobs` (+ types and the schema column list).
- `enqueueMailJob` (`@dt-mail/db`): insert in the caller's transaction; merges into a queued job with the same
  `(mailbox_id, dedupe_key)`.
- `apps/api/src/drafts/`: `GET/POST/PUT/DELETE /api/v1/drafts`, `POST /api/v1/uploads`.
- `@dt-mail/mail-html`: the sanitiser moved out of the worker (worker file re-exports it) with `remoteImages: "keep"`.
- JSON body limit 5 MB on `/api/v1/drafts` only.
- Docs: `api.md` §Drafts and uploads, `database.md` §0013, `sync-engine.md` §Mail jobs.

## Files changed (path — why)
- `packages/db/src/migrations/0013_drafts.ts`, `index.ts`, `schema.ts`, `mail-jobs.ts`, `index.ts` — tables, helper.
- `packages/mail-html/*` — shared sanitiser; `apps/worker/src/bodies/sanitize.ts`, `apps/worker/package.json` — re-export.
- `apps/api/src/drafts/*` — endpoints and tests; `apps/api/src/app.module.ts`, `setup.ts`, `package.json` — wiring.
- `packages/api-client/*` — generated. Docs as above, spec, this file.

## Deviations from the task (and why)
1. Dedupe index on queued jobs only (coordinator's draft had queued + running): a write while its job runs must queue
   a new job, not be dropped. Approved by the coordinator 2026-11-27.
2. Upload too large → status 400 `validation_failed` with `details: [{ field: "file", issue: "too_large" }]`, not 413:
   the error filter keeps status = code status (ADR-022, `api.md`); the brief said "413 as validation_failed".
3. Sanitiser moved to `@dt-mail/mail-html` (touches stream B's worker file: a one-line re-export). Coordinator approved.
4. Migration taken as 0012, renamed to 0013 after stream B2's `0012_thread_list` merged; local database reset.
5. Drafts are not in `changes` / `GET /sync` yet (the entity check has no `draft`).

## New dependencies (package@version — why)
None. `@dt-mail/mail-html` is a workspace package (sanitize-html moved with it). `express.json` comes from the Express
that `@nestjs/platform-express` already runs on (resolved through it, no direct dependency).

## How to verify (command — expected result)
- `pnpm env:up && pnpm env:seed && pnpm test:int` — `drafts.int.test.ts` passes (6 tests).
- `pnpm test` — `uploads.test.ts`, `packages/mail-html/src/sanitize.test.ts` pass.

## Test results (real outputs, counts)
Before review (2026-11-27 ~17:40 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 320 passed (320)`, build Done,
`api:check` current, `pnpm test:int` `Tests 210 passed (210)`.
After review fixes and the merge of `dev`: see "Results after review fixes and merge".

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each restored afterwards (file copied back) and the suite passed again.
| # | Break | Failing output |
|---|---|---|
| D1 | `GET` without the user filter | `× only the caller's drafts, mailboxes, messages and uploads`, `Tests 1 failed \| 4 passed (5)` |
| D2 | version not compared | `× create → get → update → delete; …`, `Tests 1 failed \| 4 passed (5)` |
| D3 | reply/forward message ownership not checked | `× only the caller's drafts, …`, `Tests 1 failed \| 4 passed (5)` |
| D4 | upload ownership not checked | `× only the caller's drafts, …`, `Tests 1 failed \| 4 passed (5)` |
| D5 | no job on create | `× moving a draft to another of the user's mailboxes …`, `Tests 1 failed \| 4 passed (5)` |
| D6 | queued job not merged (kind/payload kept) | `× create → get → update → delete; …`, `Tests 1 failed \| 4 passed (5)` (a first attempt at this break changed nothing and passed; redone) |
| D7 | CR/LF kept in the subject | `× validation: … header injection in the subject`, `Tests 1 failed \| 4 passed (5)` |
| D8 | upload quota off | `× stores one file; … the quota holds`, `Tests 1 failed \| 4 passed (5)` |
| D9 | (after review) plain-address pattern off | `× validation: …`, `Tests 1 failed \| 5 passed (6)` |
| D10 | (after review) stored HTML length unchecked | `× validation: …`, `Tests 1 failed \| 5 passed (6)` |
| D11 | (after review) 5 MB JSON parser on every route | first not caught (the sign-in DTO refused the body anyway); test changed to an unknown path (400 vs 404 shows the limit) → `× validation: …`, `Tests 1 failed \| 5 passed (6)` |
| D12 | (after review) draft quota off | `× at most 500 live drafts per user`, `Tests 1 failed \| 5 passed (6)` |

## Review round 1 (fresh-context high-tier security review: 4 bugs claimed, 6 risks, 2 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: uploads in `checkRefs` not filtered by user | **not a bug**: the query has the user filter in the commit and on disk; the reviewer most likely read the file while break D4 (which removes exactly this filter) was applied. Covered by the test and D4 |
| 2 | bug: `IsEmail` accepts `"a\r\nBcc: x"@b.c`, `"a,b<c>"@x.y`, `a@localhost` (header injection later) | plain-address pattern on top of `IsEmail`; other control characters and U+2028/2029 in names and subject become spaces; tests (D9) |
| 3 | bug: sanitiser quadratic on deep unclosed nesting (160 000 `<b>` ≈ 10 s) | ≤ 30 000 tags (`too_complex`); measured here: 20 000 nested `<b>` 61 ms, 40 000 295 ms. Received mail in the worker has the same exposure — reported to the coordinator for stream B |
| 4 | bug: sanitised output longer than the stored limit → 500 | stored length checked after sanitising → 400 `max_length`; test with 400 001 `&` (D10) |
| 5 | risk: 5 MB JSON before auth on every route | 5 MB only on `/api/v1/drafts`; test (D11) |
| 6 | risk: upload memory (multer buffers, no concurrency cap) | 2 per user / 8 in all at once, declared length checked before reading; test for the declared case |
| 7 | risk: unbounded drafts | ≤ 500 live drafts per user; test (D12) |
| 8 | risk: idempotency hash of uploads misses the file; large stored draft responses | documented (retry the same file only); stored responses expire after 24 h (cleanup TASK-024) |
| 9 | risk: latin1→UTF-8 re-decoding breaks `filename*` names; bidi spoofing | re-decode only when every code point ≤ 0xFF and the bytes are valid UTF-8; bidi controls stripped; unit tests |
| 10 | risk (for 018-2): remove payload lacks its mailbox; merges lose a remove | payload `{ draftId, mailboxId }`; consumer rules in `sync-engine.md` (append replaces every copy by header) |
| 11 | nit: partial-index predicate as a bound parameter | `sql.lit("queued")` |
| 12 | nit: unique violations under concurrency → 500 | none possible on the current paths (row lock on the draft); noted |


## Results after review fixes and merge
2026-11-27 ~17:50 UTC, after merging `dev` (2ed22c1) and renaming to `0013_drafts`, `pnpm env:reset`: lint clean,
typecheck no errors, `pnpm test` `Tests 328 passed (328)`, build Done, `api:check` current, `pnpm test:int`
`Tests 231 passed (231)`.

## NOT RUN (item — reason)
- Upload concurrency limits under real parallel load — limiter unit-tested in TASK-030c; not load-tested.

## Docs updated
`api.md`, `database.md`, `sync-engine.md`, spec, this file.

## Open questions / risks
- Orphaned uploads and deleted drafts are cleaned up by TASK-024 (rows stay until then).
- Composer HTML keeps remote image URLs (the user's own content); received mail still blocks them.

## Suggested commit message
feat: drafts and uploads API with transactional mail jobs (TASK-018-1)
