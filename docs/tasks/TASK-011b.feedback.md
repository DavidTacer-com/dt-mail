# TASK-011b feedback — clean preview snippets
Status: DONE (Built). Spec: `TASK-011b-snippets.md`. ADR-038. Migration 0022.

## Models used (part — tier — subagent yes/no)
- Investigation, `buildSnippet`, worker wiring, rebuild, tests, docs — high — no (lead, stream B4).

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## Where snippets came from (before)
One place: `makeSnippet(text)` in `apps/worker/src/bodies/fetch.ts`, from `text` = the text/plain part when present,
else mailparser's text of the HTML. A text/plain part that carried HTML went in as is (the `<section> <h2 …` case);
URLs and separator lines in text/plain were kept; the HTML (and its preheader) was never looked at when a plain part
existed. Stored in `messages.snippet`; `threads.snippet` is the latest message's (`refreshThreads`); the API and web only
pass it through.

## What I implemented
- `packages/mail-html/src/snippet.ts`: `buildSnippet({ text, html, fromName })`, `htmlText(html)`, `looksLikeHtml`,
  `SNIPPET_LENGTH` (200), `SNIPPET_VERSION` (1). Text extraction uses sanitize-html (no allowed tags) as the parser with
  `onOpenTag`/`onCloseTag`/`textFilter`; no new dependency.
- Worker: `fetchBody(client, uid, fromName)` builds the snippet from the text and the received HTML (before sanitising,
  within the tag cap); `syncBodies` passes the first sender's display name; `storeBody` writes `snippet_version`;
  `makeSnippet` removed (its cases moved to `snippet.test.ts`).
- Migration `0022_snippet_version`: `messages.snippet_version smallint not null default 0`, index
  (`mailbox_id`, `snippet_version`) where fetched.
- `apps/worker/src/bodies/snippets.ts` `rebuildSnippets`: batches of 200 under the thread lock, only changed rows get
  change records; the sync runner's cycle runs up to 10 batches after the eager bodies.

## Files changed (path — why)
- `packages/mail-html/src/snippet.ts`, `snippet.test.ts`, `index.ts` — the builder and its unit tests.
- `apps/worker/src/bodies/fetch.ts`, `store.ts`, `sync.ts`, `bodies.test.ts` — fetch-time snippets, version.
- `apps/worker/src/bodies/snippets.ts`, `snippets.int.test.ts` — rebuild of existing rows.
- `apps/worker/src/runner/sync-runner.ts` — rebuild step in the cycle.
- `packages/db/src/migrations/0022_snippet_version.ts`, `migrations/index.ts`, `schema.ts` — the column.
- Docs: `03-DECISIONS.md` (ADR-038), `technical/sync-engine.md`, `technical/database.md`, spec, this file.

## Deviations from the task (and why)
- The coordinator's brief suggested "for example a backfill job in the worker". It is a step of the existing sync
  cycle, not a BullMQ job: the progress lives in the rows (`snippet_version`), so it is resumable without a queue or a
  cursor table, and it runs under the mailbox lease and lock like every other writer (ADR-038).
- Rebuilt old rows read the stored, sanitised HTML, which keeps only `display` among the hiding styles: a preheader
  hidden by `max-height:0` / `opacity:0` leads the text there instead of standing alone (asserted in the integration
  test). New mail reads the received HTML and gets the preheader alone.
- Sender brand: a leading copy of the sender's display name is dropped (when ≥ 20 characters remain). Repeats of a brand
  later in the text stay.

## New dependencies
None.

## How to verify (command — expected result)
- `pnpm vitest run packages/mail-html` — 44 passed.
- `pnpm vitest run --config vitest.int.config.ts apps/worker/src/bodies/snippets.int.test.ts` — 3 passed (needs
  `pnpm env:up`).

## Test results (real outputs, this session, 2026-11-29)
```
pnpm lint        → exit 0
pnpm typecheck   → exit 0
pnpm test        → Test Files  50 passed (50) · Tests  480 passed (480)
pnpm build       → exit 0
pnpm api:check   → api:check: openapi.json and src/schema.ts are current
pnpm test:int    → Test Files  39 passed (39) · Tests  362 passed (362) · Duration 228.12s (final run, after the last code change)
```
Timing of the text extraction on a 1.4 MB body (10 000 hidden blocks, 200 000 words, 20 000 unclosed `<b>`): snippet
143 ms, sanitiser 158 ms on the same input (scratch test, not committed).

## Deliberate breaks
1. `dropTags` returns its input unchanged → `pnpm vitest run packages/mail-html`:
   `× drops a tag cut off at the end of a plain text` · `Tests  1 failed | 43 passed (44)`. Restored → `44 passed`.
2. `rebuildSnippets` update without `snippet_version = …` → `snippets.int.test.ts`:
   `× rebuild: old rows get new snippets in resumable batches, …` · `Tests  1 failed | 2 passed (3)`. Restored →
   `3 passed`.

## NOT RUN
- E2E (`pnpm test:e2e`, stack E2E): no web change; the list renders `snippet` as before.
- On prod data: no real mail is used (DEVELOPMENT-RULES §17). The first cycle after the release rebuilds every fetched
  row once per mailbox (database and CPU only).

## Docs updated
`03-DECISIONS.md` (ADR-038), `technical/sync-engine.md` (§Bodies snippet rules, §Snippet rebuild, runner cycle, change
records, tests), `technical/database.md` (0022).

## Open questions / risks
- Preheaders that repeat the first visible line are shown once (the preheader alone); Gmail appends the body after a
  short preheader, Outlook does not — we follow Outlook as asked.
- Change records: the first cycle after the release writes a `message` and a `thread` upsert per changed snippet; with
  many old rows a client's next `GET /api/v1/sync` gets a large page of updates once.

## Suggested commit message
`feat(worker): clean preview snippets with preheader first and a rebuild of stored rows (TASK-011b)`
