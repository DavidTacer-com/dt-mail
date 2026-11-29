# TASK-034 — List quick actions, the Unread view, instant tooltips
Depends on: TASK-015/015b (thread list, actions, server-token undo), TASK-031 (`GET /threads`), TASK-033 (mailbox scope)
Read first: docs/technical/web.md §Thread list, §Multiple mailboxes; docs/technical/api.md §Threads and messages;
docs/design/DESIGN.md; ADR-013, ADR-026, ADR-027, ADR-031; `TASK-015b.feedback.md`, `TASK-033.feedback.md`

## Why (Owner, on prod, 2026-11-29)
1. Deleting a thread needs the checkbox first, then the toolbar; a row's hover shows only Archive and Mark unread.
2. There is no quick way to see only what is unread ("Neprebrano" under Prejeto, as in Gmail).
3. Icon buttons rely on the browser's `title`, which shows only after about a second.

## Scope
### 1. Delete on hover
- Hover/focus actions of a row (desktop), in this order: the view's move (Archive; Move to Inbox in Archive, Restore
  in Trash, Not spam in Junk), **Delete** (`trash`, with the existing toast and server-token undo, ADR-031), Mark read /
  Mark unread (`quickActions` in `_lib/thread-actions.ts`).
- Rows in Trash: no Delete, because "delete forever" does not exist yet.
- Keyboard thread actions (# or Delete key) do not exist, so none are added (`z` stays the only list shortcut, for undo).

### 2. The Unread view
- `/mail/unread`, a view of the web app, not an IMAP folder: `GET /threads?view=inbox&unread=true` (+ `mailboxId` in a
  mailbox scope). In the sidebar right under Prejeto ("Neprebrano" / "Unread"), with the Inbox's unread count; the
  header shows the count and the scope like every view; it follows the mailbox switcher (one mailbox or All inboxes).
- Actions behave as in the Inbox (archive, delete and spam remove the row; undo goes back to the Inbox).
- A thread read in the view (opened, or "mark read") stays listed, read, until the user leaves the view (another view or
  scope): client state (`_lib/unread-view.ts`), never a server notion of a visit. A move out of the Inbox removes it.
- API: the `unread` filter already exists (TASK-031); migration **0024** adds the partial index
  `threads_mailbox_unread (mailbox_id, last_message_at desc, id desc) where unread_count > 0`, so the Unread list no
  longer walks every read thread. The parameter's OpenAPI description names the view; the client is regenerated.
- Both locales.

### 3. Instant tooltips
- One `Tooltip` component (`_components/Tooltip.tsx`) for icon controls: shown at once (no delay; ≤ 100 ms measured) on
  mouse/pen hover and on keyboard focus (`:focus-visible`); closes on leave, blur, press, scroll and Escape; placed below
  (above when there is no room) and never outside the viewport; nothing on touch; text from `@dt-mail/i18n`; the
  keyboard shortcut when the action has one (editor bold/italic/underline, composer and dialog close = Esc);
  `aria-describedby` while shown, icon buttons keep `aria-label`; the 80 ms fade respects `prefers-reduced-motion`.
- Used on: row hover actions, the bulk bar, the thread toolbar (below 1280 px, where its labels are hidden), theme and
  language switches, the phone menu button, composer window buttons, attach and discard, editor toolbar, mailbox dialog
  close, the original-colours toggle. The native `title` is removed there (never two tooltips). The sidebar has no
  collapse button today.

## Decisions already made (do not re-decide)
ADR-041 (this task). Design A · Papir (ADR-026). Undo by server token only (ADR-031). No new dependency.

## Tests
- Unit: `quickActions` per view (order, no Delete in Trash); `apiQuery`, `staysInView`, `undoAction`, `countView` for
  Unread; the view-membership property test with Unread's one deliberate difference; `withKept` (order, ties, pages not
  loaded, empty server answer) and `useKept`; `placeTooltip` (below, above, every edge, wider than the viewport) and
  `shortcutText`.
- Integration (`mail.int.test.ts`): `unread=true` in All inboxes and per mailbox, a limit-1 cursor walk, another user's
  unread thread never in alice's pages, bob's mailbox as alice's scope → 404, an unread thread outside the Inbox not in
  the view, EXPLAIN uses `threads_mailbox_unread`.
- E2E (`quick-actions.spec.ts`, desktop + mobile, mocked api): hover order, Delete → Trash → undo restores (server
  state checked), Trash rows without Delete; Unread under Prejeto with count, All inboxes and one mailbox, read-while-open
  kept until leaving, archive removes at once, English name; tooltip ≤ 100 ms after pointer enter, `aria-describedby`,
  leave closes, keyboard focus + Escape, inside the viewport, shortcut text, thread toolbar below 1280 px, none on touch.
- Screenshots desktop + mobile, light + dark (`docs/tasks/TASK-034/`); design-review skill.

## Must not touch
`apps/worker`, sync and mail-body code, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int &&
pnpm test:e2e` pass; feedback written in `TASK-034.feedback.md`.
