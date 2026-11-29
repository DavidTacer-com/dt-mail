# TASK-020 feedback
Status: 020-1 DONE (#93, merged) · 020-2 DONE (web; PR below)

## Models used (part — tier — subagent yes/no)
- Plan, migration, worker, parser, API, load test, docs — high — no subagent.

## Pipeline
- PR CI: see the PR (`verify`, then `integration` ∥ `images`; `e2e`).

## What I implemented (020-1)
- Migration **0025_search**: extensions `unaccent` and `btree_gin`, text search configuration `dt_search` (`simple`
  with `unaccent` first on every token type), table `message_search` with GIN (`mailbox_id`, `tsv`), cascade from
  `messages`; `messages.search_version` + index (ADR-043).
- `@dt-mail/db`: `writeSearchDocuments`, `addressText`, `SEARCH_VERSION` (1), `SEARCH_BODY_MAX` (64 000).
- Worker: `indexSearch` (newest first, 250 per transaction, `for update skip locked`, up to 20 batches per cycle after
  the snippet rebuild); `storeBody` and a changed `replaceSanitizedBody` reset `search_version`. The same step backfills
  existing mail after the release.
- API: operator parser `parseSearchQuery` + `toTsQuery` + `startOfDay`/`isTimeZone` (pure), `GET /api/v1/search`
  (`ThreadSummary` page, thread-list order and cursor, mailbox scope, `tz`), api-client regenerated.
- Load test `pnpm test:load:search` (`vitest.load.config.ts`, `apps/api/src/search/search.load.ts`).

## Files changed (path — why)
- `packages/db/src/migrations/0025_search.ts`, `migrations/index.ts`, `schema.ts` — schema.
- `packages/db/src/search.ts`, `index.ts` — search documents (also `RawBuilder` re-export).
- `apps/worker/src/search/index-messages.ts` (+ `.int.test.ts`) — indexer; `runner/sync-runner.ts` — cycle step;
  `bodies/store.ts` — version reset.
- `apps/api/src/search/*` — parser (+ unit tests), DTO, SQL, controller, module, integration and load tests;
  `app.module.ts` — module.
- `packages/api-client/openapi.json`, `src/schema.ts` — regenerated.
- `vitest.load.config.ts`, `package.json` — `test:load:search`.
- Docs: `TASK-020-search.md`, ADR-043, `technical/database.md`, `api.md`, `sync-engine.md`, this file.

## Deviations from the task (and why)
- `GET /search` also takes `tz` (IANA zone of `before:`/`after:` dates, default UTC): a date has no instant without a
  zone; the web sends the browser's.
- Results are ordered by recency only, no relevance tie-break (ties go by thread id as in the list): a rank in the
  keyset cursor would make pages unstable when mail changes. The task allowed it as optional.
- The statement runs with a transaction-local `enable_seqscan = off` (found by the load test, see below). Recorded in
  ADR-043 and `api.md`.
- `has:attachment` uses `messages.has_attachments` (the envelope's BODYSTRUCTURE flag, TASK-009), like the list's
  paperclip.

## New dependencies
None. PostgreSQL contrib extensions `unaccent` and `btree_gin` (in `postgres:17-alpine`; trusted extensions).

## How to verify
- `pnpm test -- apps/api/src/search/query.test.ts` — parser.
- `pnpm test:int -- apps/api/src/search apps/worker/src/search` — API and indexer against Postgres.
- `pnpm env:up && pnpm test:load:search` — prints p50/p95/max per query shape; fails at p95 ≥ 300 ms.

## Test results (this session, 2026-11-29)
- `pnpm lint` clean; `pnpm typecheck` 0 errors; `pnpm build` ok; `pnpm api:check`: "openapi.json and src/schema.ts are
  current".
- `pnpm test`: Test Files 54 passed, Tests 589 passed (parser: 16 tests in `query.test.ts`).
- `pnpm test:int` (after `pnpm env:up && pnpm env:seed`): Test Files 42 passed, Tests 387 passed, 267.8 s — includes
  `search.int.test.ts` 14 tests, `index-messages.int.test.ts` 6 tests, `packages/db` 9 files / 60 tests (schema =
  `expectedColumns`, up/down/up with 0025, run again after the btree_gin change: 60 passed).
- `pnpm test:load:search`: passed, see below.

## Load test (50 000 messages of one user + 20 000 of another; 30 runs per shape, page 1 and page 2)
Local Postgres 17 in Docker on the cloud session's container; through the real Nest app over HTTP (summaries included).
Fixture: two mailboxes (40 000 + 10 000 messages, threads of 1–5), another user's 20 000; bodies of 60–260 synthetic
words from a 6 000-word Zipf vocabulary; `message_search` 43 MB table, 46 MB GIN index for 70 000 rows.

First run (GIN on `tsv` alone, an extra btree on `mailbox_id`) failed on two shapes:
```
word in:trash                     p50  308.4  p95  354.8  max  387.9 ms  rows  50+
common word, one mailbox          p50  175.0  p95  219.6  max  237.8 ms  rows  50+
AssertionError: expected 354.837646999993 to be less than 300
```
EXPLAIN on the kept fixture: a parallel seq scan of `message_search` evaluating `tsv @@ 'cu':*` on every row (153 000
buffers: every vector detoasted) and, for one mailbox, the `mailbox_id` btree + the same filter. The GIN index answers
a plain term without reading vectors. Fix: GIN on (`mailbox_id`, `tsv`) with `btree_gin` (also bounds a search to the
user's entries however many tenants share the table), no separate `mailbox_id` index, `enable_seqscan = off` for the
statement. psql: in:trash 343 → 77 ms, one mailbox 72 → 47 ms.

Final run:
```
fixture: 50000 messages of the user + 20000 of another user in 61.4 s; message_search {"table":"43 MB","index":"46 MB","rows":"70000"}
rare word                         p50   24.4  p95   29.8  max   33.2 ms  rows  50+
common word                       p50   37.0  p95   47.6  max  331.2 ms  rows  50+
two common words                  p50   37.2  p95   47.2  max   56.9 ms  rows  50+
prefix, 3 letters                 p50   36.9  p95   49.6  max   54.5 ms  rows  50+
prefix, 2 letters                 p50   35.1  p95   46.3  max   51.2 ms  rows  50+
"phrase"                          p50   39.0  p95   46.3  max   56.7 ms  rows  50+
word -word                        p50   40.1  p95   49.4  max   60.1 ms  rows  50+
without diacritics                p50   33.1  p95   40.4  max   41.4 ms  rows  50+
from:local-part                   p50   47.8  p95   66.3  max   87.3 ms  rows  50+
from:address                      p50   49.6  p95   60.9  max   73.6 ms  rows  50+
to:name                           p50   77.1  p95   93.8  max  101.0 ms  rows  50+
subject:word                      p50   46.0  p95   55.7  max   61.0 ms  rows  50+
is:unread                         p50   33.2  p95   37.7  max   52.9 ms  rows  50+
is:starred                        p50   34.6  p95   44.3  max   55.9 ms  rows  50+
has:attachment in:inbox           p50   31.3  p95   41.9  max   48.9 ms  rows  50+
word after: before: (one month)   p50   57.7  p95   71.9  max   77.8 ms  rows  50+
word in:trash                     p50   42.9  p95   52.3  max   69.6 ms  rows  50+
word is:unread has:attachment     p50   48.3  p95   57.8  max   70.7 ms  rows  50+
common word, one mailbox          p50   69.0  p95   90.4  max   97.7 ms  rows  50+
all 1140 requests: p50 40.8 p95 75.9 max 331.2 ms
```

## Deliberate breaks
1. Isolation (`search.queries.ts`): tenant/mailbox scope removed from `message_search`, `messages` **and** `threads` →
   `search.int.test.ts` still 14 passed: the location condition only accepts the caller's folder ids, a third layer.
   With the folders query's mailbox scope removed as well → 8 tests fail, among them
   `AssertionError: zebrafjord: expected [ …(4) ] to not include '3bd84c5e-…'` (user B's thread found by user A).
   Restored → 14 passed.
2. Trash/Spam rule: every live folder allowed → `× in:<folder>; Trash and Spam only when asked for` (1 failed, 13
   passed). Restored → 14 passed.
3. Indexer without `for update skip locked` → `× skips rows another transaction holds …` (blocks on the held row:
   test timeout). Restored → 6 passed.
4. `storeBody` without `search_version: 0` → `× indexes a body stored later again (storeBody resets the version)`.
   Restored → 6 passed.

## NOT RUN
- Prod-size measurement: the fixture is synthetic; real bodies are longer (larger vectors, more detoasting on weighted
  terms). The numbers are from the session's container, not the prod server.

## Docs updated
`docs/tasks/TASK-020-search.md`, `docs/03-DECISIONS.md` (ADR-043), `docs/technical/database.md` (§0025),
`docs/technical/api.md` (§Search, layout), `docs/technical/sync-engine.md` (§Search indexing, cycle, layout).

## Open questions / risks
- Backfill after the release: 5 000 messages per cycle per mailbox (cycle every 2 min or on IDLE), database only. The
  Owner's mailboxes are indexed within minutes to an hour; search finds the rest as it goes.
- Without stemming, English inflections match only through the prefix of the last word (ADR-043).
- Rate limiting of `/search` is not added (none of the read endpoints have one yet).

---

# 020-2 — web search UI

## What I implemented
- Search field (`MailShell.tsx`): typing → results after 300 ms, Enter at once (`<form role="search">`), Escape and the
  header × leave; the field follows Back/Forward without overwriting what is being typed. No native clear button.
- URL state (`_lib/search.ts`): `?q=` on the current view's page; starting a search pushes a history entry, refining
  replaces it, leaving pushes the list; reload keeps the results; an opened result keeps `q`, closing returns to them.
- List (`ThreadList` with `search`): header "Rezultati iskanja" / "Search results", the query ("Za »…«") and the scope
  line, × to leave; blank query → "Iskanje" with the operator list; no rows → "Ni zadetkov." with a hint and "Išči tudi v
  Smetnjaku"; searched words marked in subject and snippet (`markMatches`, diacritics ignored); previous results stay
  dimmed while a refined query loads. Sidebar marks no folder current during a search. Both locales.
- Freshness (#94): results are cached under `["threads", "search", scope, q]`, so the change stream and every action
  refresh them (new matching mail appears; e2e). Actions in results act as in the Inbox; only Delete and Spam remove a
  row at once (`useThreadAction(view, { key, stays, counts })`, `staysInSearch`).
- `MailApi.search` (live: `GET /search` with `mailboxId` and the browser's `tz`; fake and e2e mock: word search over the
  fixtures, `ThreadStore.search`).

## Deviations
- No result count in the header: the api returns no total and the loaded rows are not one (design review round 2
  accepted it).
- The fake/mock search understands words only; the operator language is tested against the api (020-1).

## Test results (this session)
- `pnpm lint` clean, `pnpm typecheck` 0 errors.
- `pnpm test`: web + i18n 142 tests passed (new: `search.test.ts` URL/navigation/marking, `threads.test.ts` search store
  and `staysInSearch`).
- e2e `search.spec.ts` 13 passed + 1 skipped (desktop-only hover test on mobile) and `realtime.spec.ts` 6 passed after
  the final changes; `--repeat-each 3` on the first version: 39 passed. Full e2e before the design fixes: 282 passed, 112
  skipped, 3.8 min.
- Design review: FAIL in round 1, PASS in round 2, independent reviewers (`TASK-020/design-review.md`).

## Screenshots
`docs/tasks/TASK-020/{desktop,mobile}-{light,dark}-{results,no-results,empty}.png` (`SCREENSHOTS=1`, fixture mail).
