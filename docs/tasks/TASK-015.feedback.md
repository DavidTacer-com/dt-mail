# TASK-015 feedback
Status: DONE — list on the real `GET /threads` (TASK-031-1, merged while this task was in review); actions on the agreed
`POST /threads/actions`, which is not built yet. The real-server E2E from the task row ("archive, undo, mark read
reflected on server") runs against the contract-faithful store until the actions endpoint exists.

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Code review (Review round 1) — high — yes (fresh context, ran all suites).
- Design review (2 rounds) — high — yes (screenshots vs the approved tile).

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## What I implemented
- `GET /threads` via the generated client (`ThreadSummaryDto`, nullable subject/snippet handled); `POST /threads/actions`
  (agreed 2026-11-27) via plain fetch until it is built; pure rules for both.
- `ThreadList` (infinite, keyset, mailbox filter, states), rows per DESIGN.md, bulk bar, quick actions, optimistic
  updates of lists and counts, undo toast with `z`, focus management, `listDate` in `@dt-mail/core`.
- `ThreadStore` (120 synthetic threads) shared by the fake API and the e2e mock.

## Files changed (path — why)
- `apps/web/app/_lib/api/{threads,fixtures,fake,live,types,index}.ts` (+ `threads.test.ts`) — contract, store, client.
- `apps/web/app/_lib/{thread-actions,toast}.ts` (+ test) — actions, optimistic updates, toast state.
- `apps/web/app/_components/{ThreadList,Toaster,MailShell,Sidebar,Icon}.tsx`, `app/mail/[view]/page.tsx`, `globals.css`.
- `packages/core/src/dates.ts` (+ test), `packages/i18n/src/{sl,en}.json`.
- `apps/web/e2e/{threads.spec.ts,mock-api.ts,shell.spec.ts}`.
- Docs: `docs/technical/web.md`, this spec + feedback.

## Deviations from the task (and why)
- E2E runs against the store, not a real server: the endpoints do not exist yet (TASK-031). The store implements the
  agreed contract (keyset paging, filters, actions, 404 for unknown ids) and is checked by unit tests.
- Undo for moves from Starred/Sent/Drafts uses the plain inverse: the client does not know the previous location.
  Asked of TASK-031 (see Open questions).
- Labels are not shown: no labels endpoint yet.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm build && pnpm test:e2e` — 50 passed, 34 skipped (layout-specific and opt-in screenshot specs).

## Test results (real outputs, counts)
```
pnpm lint      → exit 0
pnpm typecheck → exit 0
pnpm test      → Tests 260 passed (260)
pnpm test:sh   → server-doc.test: all passed
pnpm build     → exit 0
pnpm api:check → openapi.json and src/schema.ts are current
pnpm test:int  → Test Files 22 passed (22), Tests 196 passed (196)   (Docker had stopped once; restarted, then green)
pnpm test:e2e  → 34 skipped, 50 passed; threads suite ×3: 69 passed
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Undo back to the fixed inverse (`inverseAction[action]`) → `✘ undo in Junk puts a deleted thread back in Junk, not in
   the Inbox` / `Expected: "spam" Received: "untrash"` → restored → threads suite ×3: `69 passed`.
2. Fake store with 60 threads (first version): the inbox had < 50 threads, so no second page existed and the
   infinite-scroll test failed (`toHaveCount(50)`) → 120 threads → passing. (Kept as a lesson: the test now also
   checks that pages hold no duplicates.)

## Review round 1
Code review (fresh context): 1 High, 5 Medium, 5 Low — all fixed:
1. High — undo sent a fixed inverse (spam deleted in Junk came back in the Inbox; bulk read/star undo hit threads that
   had not changed) → `undoAction(view, action)` back to the view's location, undo only for `changes(...)` ids; Junk
   quick action is `notSpam`; e2e for Junk.
2. Medium — forward actions did not refetch other views → all lists and counts refetched after every action.
3. Medium — concurrent failures restored stale snapshots → refetch on error instead of restoring.
4. Medium — a failed next page replaced the list → full error only without data; inline retry; e2e.
5. Medium (a11y) — focus lost after actions → next row / list title; e2e asserts focus.
6. Medium (a11y) — undo unreachable by keyboard → timer paused on hover/focus, `z` shortcut (`aria-keyshortcuts`); e2e.
7. Low — hidden selection after a quick action → selection pruned when rows leave.
8. Low — "yesterday" wrong around DST → calendar arithmetic; tests for both 2026 transitions.
9. Low — missing CSRF token / non-JSON 2xx → token via `/me`, error on bad body; `Idempotency-Key` on actions.
10. Low — fake store differed from the contract (offset cursor, view rules) → keyset cursor, one shared `inView`; a unit
    test checks `staysInView` against it for every view, location and action.
11. Low — doc and test gaps → `web.md` section, e2e list above, archive state asserted in the store.

Design review round 1: FAIL (bulk bar wrapped to 3 lines, checkbox column squeezed the text, toast over the sidebar,
counts not updated, hover hid the time) → all fixed: one-line icon bar, single leading slot, toast in the content area,
optimistic counts (e2e with a slow server), quick actions over the snippet with the time visible, outline checkboxes.
Round 2: FAIL on two Highs (selection pushed the rows down 48 px; rows 83–84 px) + 2 Medium → bulk bar rendered over
the list header (portal; e2e asserts the first row does not move), rows ≤ 80 px (e2e), junk fixture count consistent,
snippet fades under the quick-action pill. Round 3: **PASS** (all 8/10); Low note applied (wider fade).

## NOT RUN (item — reason)
- Real-server E2E for the task row — `POST /threads/actions` is not built; a manual run of the list against the local
  api also needs a documented local sign-in (server profile for `dt-mail.test`, TLS trust, running sync), which does
  not exist yet. Suggested for the coordinator: a `docs/technical/local-environment.md` recipe "web against local api".

## Docs updated
`docs/technical/web.md` (thread list section, e2e coverage), `docs/tasks/TASK-015-thread-list.md`.

## Open questions / risks
- For TASK-031: the actions response could carry each thread's previous location (or a `restore` action), so undo
  from Starred/Sent/Drafts returns threads exactly where they were.
- The fake's offset-free keyset cursor is base64 JSON; the real cursor format is the server's (opaque to the client).
