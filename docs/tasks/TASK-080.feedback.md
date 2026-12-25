# TASK-080 feedback

## Models used (part — tier — subagent yes/no)
All parts — high — no.

## What I implemented
- api: optional `view`, `folderId`, `unread` on `GET /search` (`search.dto.ts`, `search.controller.ts` via `viewScope`,
  `search.queries.ts` `view` option: location EXISTS + snooze/unread thread filters instead of the Trash/Spam rule).
- web: `SearchQuery.view/folderId` (`live.ts` maps Unread to inbox + unread, folder to `folderId`), `listHref` `all`,
  header scope line and toggle (`MailShell`), scoped actions (`searchActions` in `ThreadList`, used by `ThreadView`),
  no-results copy, sidebar stays current while scoped, the field/leave keep `folder`. Fake/mock search follow `view`.
- i18n: `search.inView`, `search.allFolders`, `search.everywhere`, `search.noResultsInViewHint` (sl, en).

## Deviations from the task (and why)
The Inbox is scoped too (Outlook's rule for every folder); the Owner named Sent and folders. "Išči v vseh mapah" is one
click away. Recorded in ADR-090.

## New dependencies
None.

## How to verify
- `pnpm test:int` (search) — 16 tests pass.
- `pnpm --filter @dt-mail/web test:e2e e2e/search.spec.ts` — desktop + mobile pass.
- In the app: open Poslano, search a word — only sent mail, "Samo v »Poslano«"; click "Išči v vseh mapah".

## Test results (real outputs, counts)
- `vitest run --config vitest.int.config.ts apps/api/src/search/search.int.test.ts`: Test Files 1 passed, Tests 16 passed (14 before + 2 new).
- `pnpm test`: Test Files 114 passed, Tests 1414 passed. `pnpm lint`, `pnpm typecheck`, `pnpm api:check` clean.
- Playwright desktop on search, domain-view, list-keys, invitations, own-images, nudges, realtime, open-next,
  range-select, row-star, select-all, threads-in-list, folders: 101 passed, 10 skipped, 1 failed (realtime: the new hint
  repeated "Ni zadetkov." → copy changed); after the fix search + realtime desktop + mobile: 23 passed, 1 skipped.

## Deliberate breaks
- api: the view condition replaced by the old Trash/Spam rule → "view searches only what the open view lists" failed
  (`expected [ …(3) ] to deeply equal [ Array(1) ]`); restored → 16/16 passed.
- web: `view`/`folderId` left out of `api.search` → both TASK-080 e2e tests failed (`Expected: "sent" Received: null`,
  `Expected: "folder" Received: null`); restored → passed.

## NOT RUN
- Stack E2E (`pnpm test:e2e:stack`) — not touched by this change; CI runs what the paths select.
- Load test `pnpm test:load:search` — the scoped query adds one EXISTS per matching message on an indexed
  `message_locations(message_id)` lookup; not measured.

## Docs updated
ADR-090, `docs/technical/api.md` §Search, `docs/technical/web.md` §Search, task index.

## Open questions / risks
Gmail-minded users may expect the Inbox search to cover everything; the toggle is in the header.
