# TASK-031 feedback (part 1: TASK-031-1 thread and message read endpoints)
Status: DONE (Built). Part 2 (change records) is a separate PR with `TASK-031-2.feedback.md`.

## Models used (part — tier — subagent yes/no)
- Plan, endpoints, queries, rewriter, migration, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- `apps/api/src/mail`: `GET /api/v1/threads` (views, unified or per mailbox, unread filter, keyset cursor
  `{lastMessageAt, id}`), `GET /api/v1/threads/:id` (thread + `MessageMeta[]` oldest first),
  `GET /api/v1/messages/:id/body?images=blocked|shown`. DTOs with explicit types, `@ApiErrors`, `no-store`, generated
  client. Every query scoped by tenant and the caller's mailboxes; foreign/unknown ids 404, malformed 400.
- View semantics and summary rules: ADR-027.
- `@dt-mail/core` `rewriteMailImages`: pure-string rewrite of the worker's sanitised HTML (`cid:` → signed attachment
  URL, `data-dt-src` → signed image-proxy URL only with `images=shown`; unsignable → blocked).
- Migration `0012_thread_list`: list index `(mailbox_id, last_message_at desc, id desc)` (replaces
  `threads_mailbox_last`), `messages.body_requested_at` + partial index.
- Worker `syncBodies`: requested bodies (any age) join the eager run, first.
- Test util: `createTestMailbox({ userId })` for a user's second mailbox.

## Files changed (path — why)
- `apps/api/src/mail/{mail.dto,mail.queries,threads.controller,messages.controller,mail.module}.ts`, `mail.int.test.ts`.
- `apps/api/src/app.module.ts` — `MailModule`.
- `packages/core/src/mail-html.ts`, `mail-html.test.ts`, `index.ts`.
- `packages/db/src/migrations/0012_thread_list.ts`, `migrations/index.ts`, `schema.ts`, `db.test-util.ts`.
- `apps/worker/src/bodies/sync.ts`, `sync.int.test.ts`, `bodies.test.ts` (sanitiser output through the rewriter).
- `packages/api-client/openapi.json`, `src/schema.ts` (generated).
- Docs: spec `TASK-031-thread-endpoints.md`, ADR-027, `api.md`, `database.md`, `sync-engine.md`, `technical/README.md`.

## Deviations from the task (and why)
1. Split into two PRs (ADR-023 size rule): the combined change was ~1660 changed lines of code and tests plus docs.
   Part 2 = change records; the two parts share no code file.
2. Lazy body fetch: no queue exists yet (TASK-012), so the API records the request in `messages.body_requested_at` and
   the eager body run takes requested messages first. A request only takes effect when a body run runs.
3. `failed` bodies are not re-requested by the endpoint (a permanently failed body would loop); a retry for a failed
   body can come with TASK-012's queue.
4. A `cid:` image without a matching part (or without the vault key) loses its `src` instead of keeping `cid:` (it
   could not load anyway).
5. `participants`: the first four senders by first appearance (the shape said "thread order, max 4").
6. `view` defaults to `inbox`; `folderId` with another view is 400 `not_allowed`.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check` — green.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — green; the endpoint tests are `apps/api/src/mail/mail.int.test.ts`.

## Test results (real outputs, counts)
After merging `origin/dev` again at b4911b2 (TASK-030c image proxy and attachment content; client regenerated with
both sets of routes):
```
pnpm lint / typecheck / build → exit 0
pnpm test            → Test Files 33 passed (33) · Tests 324 passed (324)
pnpm api:check       → current
pnpm test:int        → Test Files 25 passed (25) · Tests 225 passed (225) · Start at 17:33:14 · Duration 121.41s
```
After the first merge of `origin/dev` (TASK-030 account endpoints, TASK-014 web shell; ADR renumbered 026 → 027):
```
pnpm lint / typecheck / build → exit 0
pnpm test            → Test Files 29 passed (29) · Tests 247 passed (247)
pnpm api:check       → current
pnpm test:int        → Test Files 23 passed (23) · Tests 216 passed (216) · Start at 17:21:25 · Duration 116.57s
```
After review round 1, before that merge (part-1 tree, Docker stack from `pnpm env:up && pnpm env:seed`):
```
pnpm lint            → exit 0
pnpm typecheck       → exit 0
pnpm test            → Tests 231 passed (231)
pnpm build           → exit 0
pnpm api:check       → openapi.json and src/schema.ts are current
pnpm test:int        → Test Files 22 passed (22) · Tests 208 passed (208) · Start at 17:17:37 · Duration 112.82s
apps/api/src/mail    → Tests 20 passed (20)
```
Before the review (commit 6d603aa): `pnpm test` 25 files / 231 tests, `pnpm build` exit 0, `pnpm test:int` 22 files /
205 tests, 118.20 s. Combined tree before the split (parts 1 + 2): `pnpm test:int` 23 files / 212 tests, 119.21 s.

## Deliberate breaks (what was broken → failing output → restored → passing output)
Run with `/tmp/claude-0/brk.sh` (replace one code fragment, run the test file, restore, run again). Breaks 1–5 and 11,
13, 14 ran before the split, on the combined tree (same code and tests).
1. Thread detail without the mailbox scope (`threadOf`) → `× another user's thread, an unknown id and a malformed id` —
   `expected 200 to be 404` → restored → `Tests 16 passed (16)`.
2. Body without the mailbox scope → `× another user's message is 404 and records no request` — `expected 200 to be 404`
   → restored → passed.
3. List without the tenant and mailbox filter: **passed** at first (the folder-id condition alone scoped the rows). Added
   a test with a corrupt cross-mailbox location (the schema does not forbid one) → `× defence in depth: a corrupt
   location …` — `expected [ …(3) ] to not include '1ee8…'` → restored → `Tests 17 passed (17)`.
4. List without the view condition → 4 tests fail (`expected [ …(9) ] to deeply equal [ …(4) ]`) → restored → passed.
5. Starred without the Trash/Junk exclusion → `× views: …` — `expected [ …(2) ] to deeply equal [ Array(1) ]` →
   restored → passed.
6. Rewriter without attribute escaping → `× shows remote images …` and `× never lets a rewritten value break out of its
   attribute` → restored → `Tests 6 passed (6)`.
7. Body endpoint not recording the lazy request → `× pending: records the lazy fetch request once …` — `expected null to
   be an instance of Date` → restored → passed.
8. Body run ignoring requested old messages → `× 90-day rule: …` — `expected { fetched: +0, … } to match object
   { fetched: 1 }` → restored → `Tests 4 passed (4)`. (A first variant of this break failed only an older assertion; the
   test now asserts the requested fetch itself.)

## NOT RUN (item — reason)
- Large-mailbox timing of the list query (sparse views scan the thread index) — not measured; ADR-027 notes it.

## Docs updated
`docs/technical/api.md` (Threads and messages), `database.md` (0012), `sync-engine.md` (lazy fetch, next items),
`technical/README.md`, ADR-027, spec.

## Open questions / risks
- The image proxy and attachment content endpoints that consume the signed URLs are stream A's (TASK-030).
- Migration 0012 and ADR-027 were free on `origin/dev` at 2cbf0da (ADR-026 was taken by TASK-014).

## Review round 1 (fresh-context subagent, high tier)
Ran typecheck, lint, the rewriter and sanitiser unit tests, the endpoint integration tests, and a probe with 60k
threads and corrupt rows (EXPLAIN). Findings:
1. **should-fix** — thread subject, participants, draft count and folders were read with `m.thread_id = t.id` only;
   the schema does not tie `messages.thread_id` to the thread's mailbox, so a corrupt message of another user pointing at
   the caller's thread leaked its subject and sender (probe). The thread view also showed messages of the caller's
   other mailbox. **Fixed:** every subquery and the list's `exists` require `m.mailbox_id = t.mailbox_id` (and tenant,
   folder mailbox); the thread view filters by the thread's mailbox. Test with a stray message in another user's and in
   the caller's other mailbox; breaks R1 (subject unscoped → `expected '{"items":…' not to contain 'bob secret'`) and
   R2 (detail unscoped → `expected [ …(6) ] to deeply equal [ …(5) ]`; the first version of the test **passed** this
   break, because a foreign mailbox is already outside the scope — extended with the caller's own other mailbox) →
   restored → `Tests 20 passed (20)`.
2. should-fix (performance) — the unified list (`mailbox_id in (…)`) sorted all of the user's threads per page (seq
   scan + sort, 17.6 ms at 2 × 30k). **Fixed:** one keyset query per mailbox, merged in memory; unified cursor-walk test
   with limit 1; break R4 (merge order reversed) → 5 tests fail → restored → passed.
3. nit — `cid:` mapped to any part with a Content-ID (a PDF would get an inline URL), case-sensitive, last duplicate
   won. **Fixed:** inline image parts only, case-insensitive, first part wins; test + break R3 → restored → passed.
4. nit — a requested body without a reachable location stays pending; `body_requested_at` never cleared.
   **Documented** (`api.md` known limits); TASK-012's queue handles retries.
5. nit — cursor precision (milliseconds vs microseconds). **Documented**: all writers use JS dates.
6. nit (tests) — corrupt `thread_id`, unified walk. **Fixed** (findings 1, 2).
Checked without findings: tenant isolation of root queries and cursors, rewriter safety against sanitize-html 2.18.2
(escaping of `& < > "`, comments dropped), views, ties, participants, folderIds, unread, API contract, Cache-Control.

## Suggested commit message
`feat: thread list, thread view and message body endpoints (TASK-031-1)`
