# TASK-020 — Search
Depends on: TASK-009/010/011 (messages, bodies, threads), TASK-031 (`GET /threads`, `ThreadSummary`), TASK-033 (mailbox
scope), TASK-011b/016e (worker rebuild pattern: a rules version per row, batches in the sync cycle)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-011, ADR-013, ADR-025, ADR-038, ADR-040, ADR-043),
docs/technical/database.md, api.md §Threads and messages, sync-engine.md §Snippet rebuild, web.md §Thread list

## Goal
The Owner (who chose this task on 2026-11-29) types in "Išči po pošti" and finds mail by words in the subject, sender,
recipients and body, with or without diacritics, and narrows it with Gmail-style operators, in one mailbox or All inboxes.

## Split (ADR-023, PRs ≤ ~1500 lines)
- **020-1** (#93, merged): index, worker indexing and backfill, operator parser, `GET /api/v1/search`, api-client, load test.
- **020-2**: the web search UI (list area, URL state, empty and no-results states, both locales), e2e, screenshots and
  the design review. Spec of the UI: `docs/technical/web.md` §Search; review: `docs/tasks/TASK-020/design-review.md`.

## Scope
### 1. Index (migration 0025, ADR-043)
- Extensions `unaccent` and `btree_gin`; text search configuration `dt_search` = `simple` with `unaccent` first on every
  token type ("pošta" = "posta"; no stemming, no stop words: Slovenian and English mail).
- Table `message_search (message_id pk, tenant_id, mailbox_id, tsv, indexed_at)`, FK (`tenant_id`, `message_id`) →
  messages on delete cascade; GIN index on (`mailbox_id`, `tsv`). Weights: A subject, B From, C To/Cc/Bcc, D body.
- `messages.search_version smallint not null default 0` + index (`mailbox_id`, `search_version`).
- `@dt-mail/db` `writeSearchDocuments(db, docs)` and `addressText(addrs)`, `SEARCH_VERSION = 1`, body capped at
  64 000 characters, each address list at 8 000.

### 2. Worker (indexing and backfill)
- `indexSearch(deps, mailboxId, { limit? })` in `apps/worker/src/search/index-messages.ts`: rows below
  `SEARCH_VERSION`, newest first, 250 per transaction, `for update skip locked`; body text = text part, else the HTML's
  visible text (`htmlText` of `@dt-mail/mail-html`), a text part that carries HTML read as HTML. Up to 20 batches per
  sync cycle, after the snippet rebuild. Logs counts only.
- `storeBody` and a changed `replaceSanitizedBody` set `search_version = 0` (re-indexed with the body).
- Backfill of existing mail = the same step (all rows start at 0). Resumable; no job table.

### 3. Operator parser (pure, `apps/api/src/search/query.ts`)
- Words; the last bare word (or unquoted operator value) is a prefix; `"quoted phrase"` (word order); `-` negates a
  word, phrase or operator.
- `from:`, `to:` (To, Cc, Bcc), `subject:` (value may be quoted), `has:attachment`, `is:unread`, `is:starred`,
  `in:inbox|sent|drafts|archive|trash|spam`, `before:`/`after:` YYYY-MM-DD (real dates only; `after:` includes the day,
  `before:` excludes it; days in the client's time zone `tz`).
- Unknown operators or values are text. An operator without a value is ignored (being typed). At most 30 terms.
- `toTsQuery(terms)`: quoted literals only (`'` doubled, `\` escaped), `&` between terms, `!` for negation, `:*` for
  the prefix, weight labels A/B/C for `subject:`/`from:`/`to:`.

### 4. API `GET /api/v1/search?q=&mailboxId=&tz=&cursor=&limit=`
- `q` 1–500 characters; `mailboxId` one of the caller's (else 404); `tz` an IANA zone (default UTC, else 400).
- Every term applies to one message; a thread matches when one of its messages matches all terms. Trash and Spam only
  with `in:trash`/`in:spam`. Results: `ThreadSummary` page, `lastMessageAt` desc, `id` desc, the thread list's cursor.
- Scoped by tenant and the caller's mailboxes on threads, messages and search rows; the thread's own mailbox only.
- The query string is never logged. `Cache-Control: no-store`. OpenAPI + regenerated `@dt-mail/api-client`.

### 5. Performance
- `pnpm test:load:search` (vitest, `vitest.load.config.ts`): 50 000 messages of one user (two mailboxes) next to
  20 000 of another, synthetic words; 19 query shapes, page 1 and 2, 30 runs each through the real app; fails when a
  shape's p95 ≥ 300 ms. Not in CI; numbers in `TASK-020.feedback.md`.

## Decisions already made (do not re-decide)
- PostgreSQL full-text search (fixed stack); no external search engine.
- Results by recency (the thread list's order), no relevance ranking (ADR-043).
- No new dependency: `unaccent` and `btree_gin` are PostgreSQL contrib extensions in the official image.

## Tests
- Unit: parser (every operator, quoting, negation, prefix rule, unknown operators, empty values, term cap), `toTsQuery`
  escaping, dates and DST, time zones.
- Integration (api): each operator against the real schema; diacritics both ways; phrase vs words; negation; one-message
  semantics; Trash/Spam rule; dates with `tz`; syntax-breaking input; pagination with ties; mailbox scope; user B's mail
  never found by user A (words, operators, `mailboxId` both ways → 404, cursor); validation.
- Integration (worker): newest first in batches, weights per part, HTML text, re-index after `storeBody`, skip locked,
  version bump, cascade delete, long-body cap, logs without text.
- Migration: schema = `expectedColumns`, up/down/up (existing suite).
- Load: p95 < 300 ms per shape on the 50k fixture.

## Must not touch
Thread list and actions endpoints, the sanitiser rules, the web app (020-2).

## Allowed dependencies
None new (PostgreSQL extensions `unaccent`, `btree_gin`).

## Acceptance criteria
- `GET /api/v1/search` answers every operator as specified; another user's mail is never in a result.
- New and existing mail becomes searchable through the sync cycle without IMAP traffic.
- p95 < 300 ms per query shape on the 50k fixture (feedback).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check` and `pnpm test:int` pass.
