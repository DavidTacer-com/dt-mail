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
- `pnpm test` — 21 files, 185 tests pass.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — 17 files, 138 tests pass.

## Test results (real outputs, counts)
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

## Suggested commit message
`feat: message bodies, sanitised HTML, snippets and attachment metadata (TASK-010)`
