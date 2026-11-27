# TASK-010 feedback
Status: DONE (Built; not scheduled in the running worker until the queue of TASK-012 and stream A's `mailboxes`)

## Models used (part — tier — subagent yes/no)
- Spec, ADR-025, migration, worker code, corpus, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- Migration `0008_message_bodies`: `messages.snippet` / `body_state` / `body_error` + partial index of pending
  messages, `message_bodies` (text, sanitised HTML, remote image count, truncated), `attachments` (metadata, part id,
  `storage_key` null).
- Worker `bodies/`: part plan from BODYSTRUCTURE, download of text parts only (≤ 1 MB each), mailparser decoding,
  sanitize-html allow-list with remote images moved to `data-dt-src`, snippet, per-message store, eager 90-day run and
  lazy fetch by id, per-message failure marking.
- ADR-025: sanitize-html (Owner's choice) and bodies in Postgres for the beta.

## Files changed (path — why)
- `packages/db/src/migrations/0008_message_bodies.ts`, `migrations/index.ts`, `schema.ts` — tables and types.
- `packages/db/src/bodies.int.test.ts` — constraints and cascades.
- `apps/worker/src/bodies/{structure,sanitize,fetch,store,sync}.ts` — the feature.
- `apps/worker/src/bodies/{bodies.test,sync.int.test,corpus.test-util}.ts` — tests and the regression corpus.
- `apps/worker/package.json`, `pnpm-lock.yaml` — `mailparser`, `sanitize-html`, their types.
- `docs/03-DECISIONS.md` (ADR-025), `docs/technical/sync-engine.md`, `database.md`,
  `docs/tasks/TASK-010-message-bodies.md` (spec), this file.

## Deviations from the task (and why)
1. Bodies are not parsed from the full message source but per text part (`n.MIME` + `n`): downloading the whole
   source would download every attachment, which ADR-011 forbids. mailparser still decodes each part.
2. `<style>` blocks are dropped instead of sanitised (sanitize-html cannot sanitise CSS rules safely); inline styles
   of a safe property list are kept. Layouts depending on `<style>` render plainer (ADR-025 consequence).
3. The lazy fetch on open is the function `syncBodies(…, { messageIds })`; the request path from the API to the worker
   (queue) arrives with TASK-012. The low-priority back-fill of older bodies is not scheduled yet either.
4. Attachment `size` is the encoded size from BODYSTRUCTURE (base64 is ~4/3 of the file); the decoded size is only
   known after download.

## New dependencies (package@version — why)
- `mailparser@^3.15.0` — MIME decoding (fixed stack, ADR-003).
- `sanitize-html@^2.18.2` — HTML sanitising (Owner, 2026-11-27, ADR-025).
- dev: `@types/mailparser`, `@types/sanitize-html` — types.

## How to verify (command — expected result)
- `pnpm test` — 21 files, 192 tests pass.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — 17 files, 139 tests pass.

## Test results (real outputs, counts)
Final, after review round 1, on a reset stack (`pnpm env:reset && pnpm env:up && pnpm env:seed`):
```
pnpm db:migrate      → … up 0008_message_bodies: Success
pnpm lint            → exit 0
pnpm typecheck       → 0 errors
pnpm test            → Test Files 21 passed (21) · Tests 192 passed (192)
pnpm build           → ok
pnpm api:check       → current
pnpm test:int        → Test Files 17 passed (17) · Tests 139 passed (139) · Duration 60.68s
```
The corpus now has 19 messages (`{ fetched: 19, failed: 0, retried: 0, skippedFolders: 0 }`).
Before the review (first commit):
```
pnpm lint            → exit 0
pnpm typecheck       → 0 errors
pnpm test            → Test Files 21 passed (21) · Tests 185 passed (185)
pnpm build           → ok
pnpm api:check       → api:check: openapi.json and src/schema.ts are current
pnpm test:int        → Test Files 17 passed (17) · Tests 138 passed (138) · Duration 57.44s
```
Body integration tests: `regression corpus …` (14 messages, `{ fetched: 14, failed: 0 }`), `fixture mailbox …`
(8 fetched), `90-day rule …` (`{ recent: fetched, old: pending, vanishing: failed:gone }`, then lazy fetch of `old`).

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Every attribute allowed in the sanitiser → unit `× removes event handler` (`Tests 1 failed | 21 passed (22)`) and
   integration `AssertionError: hostile-html: not onclick: expected '<p onclick="steal()">Hello</p>…' not to contain
   'onclick'` → restored → passed.
2. Remote images keep `src` → `× moves remote images to data-dt-src …` → restored → passed.
3. No 90-day filter → `× 90-day rule …` — `expected { fetched: 2, failed: 1, … } to deeply equal { fetched: 1,
   failed: 1, … }` → restored → passed.
4. Body text not cleaned → `× regression corpus …` — `expected { fetched: 13, failed: 1, … } to deeply equal
   { fetched: 14, failed: 0, … }` (the NUL body was refused by Postgres) → restored → passed.
5. Every leaf treated as a text part (attachments would be downloaded) → `× mixed with related html + cid image +
   attachments: only text parts are fetched`, `× embedded message and calendar are attachments …`
   (`Tests 2 failed | 20 passed (22)`) → restored → `Tests 22 passed (22)`.

6. (review round 1) Fetch attempt not counted before the fetch → `× failure handling …` — `expected
   'pending/conn:closed/0' to be 'failed/conn:closed/3'` (a connection-killing message would stall the mailbox
   forever) → restored → passed.
7. (review round 1) Folder open errors not caught → `× failure handling …` — the run died with `Command failed`
   (NONEXISTENT) on the deleted folder → restored → passed.
8. (review round 1) Relative hrefs kept → `× removes relative link (would resolve against the app)`,
   `× removes query-only link` (`Tests 2 failed | 27 passed (29)`) → restored → passed.
9. (review round 1) Plain footer left out of the HTML view → `AssertionError: footer: LIST FOOTER
   &lt;unsubscribe&gt;: expected '<p>main html</p>' to contain …` → restored → `Tests 4 passed (4)`.

## NOT RUN (item — reason)
- Rendering of the stored HTML in a browser — TASK-016 (sandboxed iframe, image proxy).
- Worker image build locally — CI `images` job.

## Docs updated
ADR-025, `docs/technical/sync-engine.md` (Bodies), `database.md` (three table rows).

## Open questions / risks
- Postgres holds every body of the last 90 days (and lazily older ones); sizing for the beta is fine, object storage
  can replace `message_bodies` later (ADR-025).
- Migration number `0008` is taken right before merge (ADR-023).
- New mailbox-scoped tables for the FK note: none (`message_bodies` and `attachments` hang off `messages`).

## Review round 1 (fresh-context subagent, high tier)
Ran lint, typecheck, test (185), build, test:int (138), ~75 sanitiser payloads, real-Dovecot fetch experiments and an
EXPLAIN on 60k synthetic messages (pending query 12.5 ms for 500 rows). No blockers; the sanitiser held except relative
links. Findings and what was done:
1. should-fix — a deleted folder aborted every run (`getMailboxLock` outside the per-message try). **Fixed:** caught
   per folder, counted in `skippedFolders`; test + break 7.
2. should-fix — transient IMAP/DB errors became permanent `failed`, mislabelled `parse:Error`. **Fixed:**
   `classifyBodyError` (permanent: gone, structure, parse, db class 22/23/54; transient: `imap:<code>`, other db,
   `conn:*`), retries up to 3 attempts (`body_attempts`, new column in this migration).
3. should-fix — a message that kills the connection would stall the mailbox. **Fixed:** the attempt is counted before
   the fetch; given up after 3; test + break 6.
4. should-fix — a text part with an unusual disposition (`x-body`) was chosen as body but dropped by mailparser.
   **Fixed:** body only without disposition or `inline`; such parts are attachments; corpus case `weird-disposition`.
5. should-fix — AMP / watch-html alternatives listed as attachments. **Fixed:** unchosen alternatives are neither,
   except named files; unit test + corpus case `amp-alternative`.
6. should-fix — plain parts next to HTML (list footers) missing from the HTML view. **Fixed:** ordered `display`
   list, plain parts as escaped pre-wrap blocks, no `<hr>`; corpus case `footer` + break 9.
7. should-fix — no total size cap per message. **Fixed:** 2 MB encoded per message (`MAX_MESSAGE_BYTES`).
8. should-fix (sanitiser) — relative hrefs kept (would resolve against the app in the iframe). **Fixed:** only
   absolute http/https/mailto/tel and `#`; unit tests + break 8.
9. should-fix — HTML-only snippets contained link and image URLs. **Fixed:** `[url]` markers stripped; corpus case
   `html-links-snippet`.
10. nit — missing structure reported as `gone`. **Fixed:** `structure` kind.
11. nit — a part without headers started with a blank line. **Fixed;** corpus case `no-header-part`.
12. nit — a failing lazy re-fetch overwrote `fetched`; a body stored for a deleted message counted as fetched.
    **Fixed** (`markBodyFailed` skips fetched rows; `storeBody` returns false).
13. nit — `background:#fff` and `font: 12px/1.5` dropped. **Fixed** (colour-only `background`, `/` allowed); unit test.
14. nit — kysely deprecation warning on stdout. **Fixed** (`ob.desc().nullsLast()`).
15. nit — snippet attribution rules. **Fixed** for the Slovenian Gmail form and Outlook separators; a Gmail
    attribution wrapped over two lines is still kept (accepted).
16. should-fix (tests) — weak assertions. **Fixed:** part ids asserted for every corpus attachment, `čšž` in
    undeclared 8-bit, inner forward text absent, 1 MB cut asserted near the limit, new tests for UIDVALIDITY skip,
    deleted folder, dead connection, transient errors, AMP, odd disposition, relative links.
17. nit — ADR-025 wording and docs. **Fixed:** refines ADR-003/016, stand-in decision moved to attachment caching
    (TASK-016), "1 MB encoded" and the 2 MB total, `TEXT` removed from the `part_id` check.
Not done: batching BODYSTRUCTURE fetches per folder (2 round trips per message, ~30–40 s per 500 messages at 30 ms
RTT) — left for TASK-012's scheduler tuning.

## Suggested commit message
`feat: message bodies, sanitised HTML, snippets and attachment metadata (TASK-010)`
