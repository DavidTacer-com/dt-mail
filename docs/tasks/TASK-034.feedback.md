# TASK-034 feedback
Status: DONE in a PR to `dev`, not merged by the stream (coordinator reviews and merges).

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (lead session, stream C7).
- Design review (independent reviewer, screenshots and documents only) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## What I implemented
1. **Delete on hover.** `quickActions(view, unread)`: the view's move, Delete (`trash`, existing toast + server-token
   undo), Mark read/unread, in this order. Trash rows: Restore + read state only (no "delete forever" exists). No
   keyboard thread actions exist (# / Delete), so none were added; `z` (undo) is unchanged.
2. **Unread view.** `/mail/unread` ("Neprebrano" / "Unread"), right under Prejeto, Inbox's unread count, follows the
   mailbox switcher. Client maps it to `GET /threads?view=inbox&unread=true` (`apiQuery`). Actions behave as in the
   Inbox. Threads read in the view (open or "mark read") stay, read, until the view is left (`_lib/unread-view.ts`:
   `useKept` + `withKept`); moves out of the Inbox remove them at once. API: the `unread` filter already existed
   (TASK-031); migration **0024** adds partial index `threads_mailbox_unread`; OpenAPI description updated, client
   regenerated. ADR-041.
3. **Instant tooltips.** `Tooltip.tsx` (+ pure `_lib/tooltip.ts`): at once on mouse/pen hover and keyboard focus, none
   on touch, closes on leave/blur/press/scroll/Escape (Escape caught first so it does not also close the composer or
   dialog), below or above, clamped 8 px inside the viewport, portal into the control's `<dialog>` when inside one,
   `aria-describedby` while shown, `aria-label` kept, i18n text, shortcuts (editor ⌘B/⌘I/⌘U or Ctrl+…, Esc on composer
   and dialog close), 80 ms fade removed under `prefers-reduced-motion`. Replaces `title` on: row hover actions, bulk
   bar, thread toolbar (below 1280 px, where its labels are hidden), theme/language switches, phone menu button,
   composer window buttons, attach, discard, editor toolbar, mailbox dialog close, original-colours toggle. The
   sidebar has no collapse button today.

## Files changed (path — why)
- `packages/db/src/migrations/0024_thread_unread_list.ts`, `index.ts` — partial index.
- `apps/api/src/mail/mail.dto.ts` — `unread` description; `mail.int.test.ts` — Unread/authz/index test.
- `packages/api-client/{openapi.json,src/schema.ts}` — regenerated.
- `packages/i18n/src/{sl,en}.json` — `view.unread`.
- `apps/web/app/_lib/api/{types,threads,live}.ts` — `unread` view, `ApiView`, `countView`, `apiQuery`, rules.
- `apps/web/app/_lib/{thread-actions,unread-view,tooltip,mailboxes}.ts` (+ tests) — quick actions, kept rows,
  placement.
- `apps/web/app/_components/Tooltip.tsx` (new), `ThreadList`, `Sidebar`, `MailShell`, `ThreadView`, `Preferences`,
  `RichEditor`, `Composer`, `MailboxDialog`, `MessageCard`, `Icon` (unread icon), `globals.css` (fade).
- `apps/web/e2e/quick-actions.spec.ts` (new), `screenshots.spec.ts` (TASK-034 shots).
- Docs: spec, ADR-041, `technical/{web,api,database}.md`, `design/DESIGN.md`, screenshots `docs/tasks/TASK-034/`.

## Deviations from the task (and why)
- The `unread=true` filter already existed with tests; added the index, the authz/pagination test and the
  description (so the client is regenerated) instead of a new parameter.
- The Unread count is the Inbox's unread **message** count (as Prejeto shows), not a thread count; no new count
  endpoint (ADR-041).
- No keyboard Delete / `#`: the app has no keyboard thread actions (Owner: "if keyboard actions exist").
- The thread toolbar shows tooltips only below 1280 px; at 1280 px and wider its buttons carry visible labels.

## New dependencies
None.

## How to verify
- Desktop: hover a row → Arhiviraj, Izbriši, Označi kot prebrano; tooltip appears at once; Izbriši → "Premaknjeno v
  smetnjak." → Razveljavi restores. In Smetnjak: Obnovi + read state only.
- Sidebar "Neprebrano" under Prejeto with the same count; open a thread there → it stays (read) until you go to another
  view; with `?mailbox=` only that mailbox's unread threads.

## Test results (this session)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm test`: 53 files, 573 tests passed; `pnpm api:check`: current;
  `pnpm build`: done.
- `pnpm test:int`: 40 files, 367 tests passed (199.6 s) — includes the new Unread test (All inboxes and per mailbox,
  limit-1 cursor walk, bob's unread thread never in alice's pages, bob's mailbox as alice's scope → 404, unread thread
  outside Inbox not listed, EXPLAIN uses `threads_mailbox_unread`).
- `playwright test` (full, desktop + mobile): 251 passed, 101 skipped (screenshot/stack-only and per-device skips),
  0 failed (3.2 min). `quick-actions.spec.ts`: 15 passed, 7 skipped (hover/tooltip tests are desktop-only; the touch
  test is mobile-only). Measured: "tooltip shown 5.4 ms after pointer enter" (limit 100 ms).

## Deliberate breaks
- Delete also in Trash (`quickActions` without the Trash rule) → `thread-actions.test.ts`: "Tests 1 failed | 4 passed
  (5)" → restored → "Tests 5 passed (5)".
- Foreign `mailboxId` check removed in `ThreadsController.list` → Unread int test: "AssertionError: expected 200 to be
  404", "Tests 1 failed | 20 skipped (21)" → restored → `mail.int.test.ts` "Tests 21 passed (21)".

## Design review
Independent reviewer (screenshots + spec + DESIGN.md only), round 1: **PASS**, no required changes. Scores: hierarchy 8,
composition 8, typography 8, colour 8, layout 8, components 8, responsive 7, motion n/a, accessibility 7, brand fit 8.
Notes accepted as is: the Delete tooltip briefly covers the next row's time while hovering; the Unread icon (envelope
with a dot) could later echo the block language with a square. Evidence gaps it named are covered by e2e (keyboard
focus, viewport edges, toolbar below 1280 px, Trash row, kept row).

## NOT RUN
- Stack E2E (`pnpm test:e2e:stack`) — not needed for this change (no worker/IMAP behaviour); CI runs the PR jobs.

## Docs updated
Spec, ADR-041, `docs/technical/web.md`, `api.md`, `database.md`, `docs/design/DESIGN.md`.

## Open questions / risks
- Kept rows in Unread show the state of the last action's answer; a change on another device appears when the view
  is reopened (until live push, TASK-017).
- "Delete forever" in Trash is a candidate follow-up task.
