# TASK-018 feedback
Status: BUILT — part 1 (drafts and uploads API, `mail_jobs` outbox, PR #48, merged) and part 2 (`@dt-mail/mime`, worker
writes drafts to IMAP, this PR).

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

---

# Part 2 (018-2): MIME and the worker's draft jobs

## Models used
- Implementation, tests, docs — high — no. Security review round 1 — high — yes (fresh context, read-only).

## What I implemented
- `packages/mime` (`@dt-mail/mime`): `buildMessage`, `draftMessageId`, `MimeBuildError`.
- `apps/worker/src/jobs/queue.ts` (claim, complete, retry, defer, heartbeat, lease), `drafts.ts` (append/remove),
  `runner.ts` (error mapping, loop); `apps/worker/src/mailbox/db-directory.ts`; `main.ts` starts the runner when the
  worker has `PGHOST` and `DT_VAULT_KEYS_FILE`.
- API follow-ups: appends due 10 s after the first save (debounce), attachments of one draft ≤ 25 MB together.
- `enqueueMailJob`: a merge resets attempts and keeps the earlier `run_after`.
- Docs: `sync-engine.md` §Mail jobs (consumer, drafts), `api.md`, spec §Scope (018-2).

## Deviations
1. The runner is not started on prod yet: the prod compose gives the worker no database variables (wired with the sync
   scheduler, stream B). Locally and in tests it runs.
2. `forwardOfMessageId` is stored but not used in the MIME yet (no forward threading or original attachments; TASK-019).
3. Message-ID of a draft copy carries the draft id (`dt-draft.<id>.<version>@…`). TASK-019 must give sent messages a
   random Message-ID (the reviewer's point: draft ids would otherwise reach recipients).

## New dependencies
None outside the fixed stack: `nodemailer` (worker stack, ADR-003; already in `@dt-mail/mail-servers`) in `@dt-mail/mime`;
workspace packages `@dt-mail/mime`, `@dt-mail/vault`, `@dt-mail/mail-servers` in the worker.

## Deliberate breaks
| # | Break | Failing output |
|---|---|---|
| W1 | older copies not removed after an append | `× append writes one \Draft copy; …`, `Tests 1 failed \| 4 passed (5)` |
| W2 | the draft's mailbox not compared (moved draft appended to the old mailbox) | `× a draft moved to another mailbox …`, `Tests 1 failed \| 4 passed (5)` |
| W3 | Bcc dropped from the draft copy | `× append writes one \Draft copy; …`, `Tests 1 failed \| 4 passed (5)` |
| W4 | several running jobs per mailbox | `× one running job per mailbox; …`, `Tests 1 failed \| 4 passed (5)` |
| W5 | retries never give up | `× unreachable server: retried with backoff, then failed; …`, `Tests 1 failed \| 4 passed (5)` |
| W6 | `auth_failed` mailbox returned by the directory | same test fails, `Tests 1 failed \| 4 passed (5)` |
| W7 | (after review) no exact header / `\Draft` check | `× only exact copies are deleted: …`, `Tests 1 failed \| 9 passed (10)` |
| W8 | (after review) delete every copy but ours | first test (two parallel runs) did not catch it (timing); replaced by a deterministic test that appends a newer copy right after ours → `× an append deletes only older copies: …`, `Tests 1 failed \| 8 passed (9)` |
| W9 | (after review) a remove may create Drafts | the integration test could not catch it (the local Dovecot auto-creates Drafts); replaced by a unit test with a fake client → `× prefers the \Drafts special-use folder, …`, `× creates (and subscribes) one only for an append, …`, `Tests 2 failed (2)` |
| W10 | (after review) refused password retried | `× a refused password pauses the mailbox …`, `Tests 1 failed \| 9 passed (10)` |
| W11 | (after review) a merge keeps retry state | `× a merge resets retry state; …`, `Tests 1 failed \| 9 passed (10)` |

## Review round 1 (fresh-context high-tier review: 2 bugs, 6 risks, 3 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: lease recovery could run a job twice; both runs delete each other's copy → draft lost on IMAP; stale run overwrites the newer outcome | only older (lower-UID) copies are deleted; heartbeat every minute; every outcome update names the claim (`running` + attempts); test (W8) |
| 2 | bug: `search`/`messageDelete` returning `false` taken as "nothing"/success | strict SEARCH; `false` throws `ImapRefusedError` (retried) |
| 3 | risk: without UIDPLUS a plain EXPUNGE removes the user's other `\Deleted` messages | without UIDPLUS only `\Deleted` is set, no EXPUNGE (not testable against the local Dovecot, which has UIDPLUS) |
| 4 | risk: SEARCH HEADER is a substring match; forged headers; draft id in sent Message-IDs | SEARCH + `DRAFT`, then exact header value and `\Draft` per candidate; test with a forged list value, a copy without `\Draft`, another case and another folder (W7); sent Message-ID → TASK-019 (deviation 3) |
| 5 | risk: memory/bandwidth: every autosave re-uploads up to ~250 MB | ≤ 25 MB of attachments per draft (api); messages over 30 MB or APPENDLIMIT fail permanently (`message_too_large`); appends debounced 10 s |
| 6 | risk: jobs of a paused mailbox burn attempts and are never retried; wrong password retried 5 times | deferral without counting an attempt; a refused password pauses the mailbox (`auth_failed`); tests (W6, W10) |
| 7 | risk: every TypeError treated as permanent | `MimeBuildError` from `@dt-mail/mime`; error class logged |
| 8 | risk: remove creates Drafts; returned literal path, top-level name only | remove never creates; created path from the server, subscribed; any-level name match on selectable folders; unit tests (W9) |
| 9 | nit: recovery re-runs exhausted jobs; merged jobs inherit backoff | recovery fails exhausted jobs (`lease_expired`); merge resets attempts, earlier `run_after`; test (W11) |
| 10 | nit: interval ticks pile up during a long job | `setTimeout` loop, one pass at a time |
| 11 | nit: docs (claim mechanism), forward not used | docs corrected; forward noted (deviation 2) |


## NOT RUN (018-2)
- A server without UIDPLUS (the local Dovecot has it): the flag-only path is not exercised by a test.
- The runner on prod (not started there yet, deviation 1).

## Results 018-2
Before review (2026-11-27 ~18:10 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 348 passed (348)`, build Done,
`api:check` current, `pnpm test:int` `Tests 245 passed (245)`.
After the review fixes (~18:20 UTC): `pnpm test` `Tests 350 passed (350)`, `pnpm test:int` `Tests 249 passed (249)`.
After merging `dev` (e3d3cc1, TASK-031-3) and `pnpm env:reset` (~18:30 UTC): lint clean, typecheck no errors,
`pnpm test` `Tests 353 passed (353)`, build Done, `api:check` current. `pnpm test:int` first run:
`Tests 1 failed | 249 passed (250)` — stream B's new test `purging a folder of 70 000 messages works` hit the 10 s
`statement_timeout` (`threadsOfFolders`) while the whole suite ran; this branch does not change that path. The test
alone: `Tests 1 passed | 11 skipped (12)`; the full suite again: `Test Files 28 passed (28)`, `Tests 250 passed (250)`.
Reported to the coordinator for stream B (timing-sensitive under load).

## Suggested commit message
feat: drafts and uploads API with transactional mail jobs (TASK-018-1)

# Part 3 (018-UI): the web composer

## Models used
- Spec, implementation, tests, docs — high — no (stream C lead).
- Code review round 1 — high — yes (fresh context, read-only). Design review round 1 — high — yes (fresh context, screenshots only).

## What I implemented
- `apps/web`: `Composer.tsx` (dock, windows, fields, attachments, autosave status, conflict banner), `RecipientField.tsx`,
  `RichEditor.tsx` (TipTap, ADR-030); reply / reply all / forward (`ReplyBar` in `MessageCard`), "Nadaljuj z urejanjem"
  on draft messages; compose buttons in the sidebar and on the phone.
- `_lib/compose.ts` (address rule, recipients, reply set-up, draft body, links), `_lib/compose-store.ts`,
  `_lib/use-draft.ts` (autosave), `_lib/format.ts`; `MailApi` + live/fake: identities, drafts, uploads; fixtures with a
  `DraftStore` and a draft thread.
- i18n (sl, en) `compose.*`; ADR-030; `web.md` §Composer; spec `TASK-018-composer.md`.

## Deviations
1. Sending is TASK-019: "Pošlji" says so and keeps the draft.
2. ~2 400 changed lines (over the ~1 500 guide): tests (~600), docs (~200) and two review rounds; the composer is one feature.
3. The quoted original passes through the editor schema (tables, images, colours are lost in replies; ADR-030).
4. Signatures are inserted when `GET /identities` returns `signatureHtml` (the api returns null until signature
   settings exist); changing "Od" does not swap the signature.
5. No real-server check that a draft reaches IMAP Drafts from the browser (needs the web-against-api recipe, TASK-012);
   the api → IMAP path is covered by TASK-018-2's integration tests.

## New dependencies
`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/core` 3.33.1 (exact; published 2026-11-10) — Owner
approved 2026-11-27 ("TipTap (priporočam)").

## Deliberate breaks
| # | Break | Failing output |
|---|---|---|
| D1 | a retried create gets a new Idempotency-Key | `✘ lost response › the retry resends the same request with its key …`, `Expected: "6987…"`, `Received: "62bb…"` |
| D2 | no CSRF header on draft writes | `✘ a new message autosaves once typed …`, `Expected: "fixture-csrf-token"`, `Received: null` |
| D3 | "empty" ignores the starting text (signature) | `✘ typed and cleared again is still empty …` (a draft was written) |
| D4 | the window limit drops the oldest window even with unsaved changes | `× beyond the limit the oldest saved window gives way …`, `Tests 1 failed \| 2 passed (3)` |
| D5 | `safeLink` accepts any scheme | `× allows web and mail links only`, `Tests 1 failed \| 11 passed (12)` |
All restored; the same tests pass again.

## Review round 1 — code (fresh-context high-tier: 6 bugs, 4 risks/nits on state, a11y and tests)
| # | Finding | Action |
|---|---|---|
| B1 | typed-then-cleared new message: "saving" forever, window cannot close | empty → not dirty, status idle; e2e |
| B2 | a retry made a new Idempotency-Key: duplicate draft after a lost response, false 409 on PUT | the pending request (body + key) is resent unchanged until answered; newer edits follow; mock replays by key; e2e (D1) |
| B3 | 404 on PUT retried forever; DELETE 404 trapped the window; failed discard stopped autosave | PUT 404 re-creates the draft with the text; DELETE 404 = done; autosave resumes after a failed discard; e2e |
| B4 | opening a 4th window dropped one with unsaved changes | the oldest *saved* window gives way, else a toast and nothing opens; unit test (D4) |
| B5 | untouched quote/signature stored with empty `text` | editor reports its starting HTML/text (`onStart`); e2e |
| B6 | client accepted addresses the api rejects (isEmail rules), names > 200, > 100 recipients, parallel uploads over 25 MB, > 50 files | isEmail label/dot/length/TLD rules; names capped; recipients beyond 100 marked invalid; running uploads counted; 50-file limit; unit tests |
| R1 | closing during an upload | close waits for running uploads, then saves |
| R2 | reopening a just-removed draft may conflict with its own last save | not changed: the banner resolves it ("Obdrži mojo"); noted |
| R3/R4 | conflict load failure silent; double Escape | toast on failure; close guarded |
| a11y | phone/expanded window not modal; focus not returned; status not announced; Minimise in expanded; link button state | page behind `inert` + `aria-modal` (e2e); focus returns to the opener (e2e); polite `status` for "Shranjeno ob"; Minimise hidden when expanded; `aria-expanded` |
| other | relative links accepted; Reply all with only own address; reopen did not bring a draft forward; test gaps | `safeLink` needs a host / valid mailto; own addresses excluded; reopened window moves to the front (unit); forward link and close-after-retry asserted |
| not done | toolbar roving tabindex, Backspace chip announcement, zero-width/bidi in addresses (api too) | nits / reported for the api |

## Design review (design-review skill; a fresh reviewer per round, screenshots + BRIEF/DESIGN only)
| Round | Verdict | Required changes → action |
|---|---|---|
| 1 | FAIL (hierarchy 6, composition 5, layout 6, responsive 6) | **High:** the docked reply covered the message being answered → replies/forwards are written under the conversation (`InlineComposers`), docked only when it is closed; docked window gets a real elevation. Medium: subject twice → title shows the mode (Odgovor / Novo sporočilo / Posredovanje / Osnutek), "Zadeva" in the label column, regular weight; loud attribution → inside the quote, UI face 14.5 px, muted (wording kept neutral "Od: …" — Slovenian verbs are gendered); uneven quote spacing → image-only/empty paragraphs dropped, 0.65 em rhythm; error aligned to the value column, 14 px; Kp/Skp kept on the Za row; toolbar moved above the send row, no divider under the subject. Not changed: white HTML sheet in dark (ADR-028). |
| 2 | FAIL (responsive 6, rest ≥ 7) | Mobile Za row band → input shrinks inline; mobile send row on the 16 px gutter with safe-area padding; send row sticky at the reading pane's bottom (pane bottom space as an element so sticky hits the real edge); subject wraps (field-sizing textarea, Enter ignored); one value column (custom select chevron, wider label column). |
| 3 | **PASS** (all ≥ 7, brand fit 9, no template signals) | Polish taken: one border token (`field`) for docked and inline. Left as notes: mobile editor min-height gap, toast position (TASK-015 component), error line wrapping, divider width in the thread view (TASK-016). |
Screenshots: `docs/tasks/TASK-018/` (desktop/mobile × light/dark reply, desktop full reply, desktop new message).

## NOT RUN (018-UI)
- Draft → IMAP Drafts from the browser against a real server (needs the web-against-api recipe; api → IMAP is covered by 018-2).
- Send and undo in the composer: the api (TASK-019-1/2) merged while this PR was in review; wired in the next PR.

## Results 018-UI
Before review (2026-11-27 ~19:00 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 370 passed (370)`, build Done,
`api:check` current, `pnpm test:int` first run `Tests 1 failed | 249 passed (250)` — stream B's
`purging a folder of 70 000 messages works` hit `statement_timeout` while builds ran in parallel (path not touched
here); alone `Tests 12 passed (12)`, full suite again `Tests 250 passed (250)`. E2E `101 passed`.
After both review rounds and merging `dev` (632b775, ~19:55 UTC): lint clean, typecheck no errors, `pnpm test`
`Test Files 43 passed (43)`, `Tests 373 passed (373)`, build Done, `api:check` "openapi.json and src/schema.ts are
current", `pnpm test:int` `Test Files 32 passed (32)`, `Tests 286 passed (286)`, `pnpm test:e2e` `101 passed`
(41 skipped: screenshot specs and project-specific cases). Compose spec alone 3× repeated: `72 passed` (before review).
