# TASK-070 — Report spam from the open conversation
Depends on: TASK-021b (list keys), TASK-049/049b (reader toolbar), TASK-060 / ADR-079 (block sender after spam).
Read first: docs/00-MANIFEST.md, ADR-079, `apps/web/app/_lib/thread-actions.ts`, `apps/web/app/_lib/list-keys.ts`,
`apps/web/app/_components/ThreadView.tsx`, `apps/web/app/_components/ThreadList.tsx`.

## Goal
The Owner opened a suspicious mail in the reader and could not find how to mark it as spam: "Vsiljena pošta" existed only
in the list's bulk bar. After this task the reader's toolbar has it, and Gmail's `!` does the same from the keyboard.

## Scope
### 1. Reader toolbar (web)
- `spamAction(view)` (thread-actions.ts): `spam` where `actionsFor` offers it (Inbox, Unread, a user folder, search
  results which act as the Inbox), `notSpam` in Junk, nothing in Archive, Trash and Drafts. Derived from `actionsFor`, so
  the toolbar and the bulk bar cannot drift apart.
- ThreadView: a "Vsiljena pošta" button (icon `junk`, the existing triangle) after Delete, through the existing `run(a)`:
  same toast with Undo and "Blokiraj pošiljatelja" (ADR-079), same removal from the list and hand-over to the next
  thread. In Junk the view's move already is "Ni vsiljena pošta", so it is not offered twice.
- Narrow widths: the label is `low` priority (collapses to `sr-only` at the toolbar's 780 px container width, before
  the other labels); the accessible name stays; the tooltip names the action and its key.

### 2. Keyboard (web)
- `!` (with or without Shift: it is Shift+1 on most layouts) is the list key `spam`: the selection, else the focused
  row, else the open conversation. Same guards as every list key (not while typing, in a dialog or composer, with
  Ctrl/⌘/Alt, during IME composition, not held down). In Archive, Trash and Drafts it does nothing.
- Shown in the tooltip (`!`) and as `aria-keyshortcuts` of the reader button and the bulk bar button. There is no
  keyboard help screen in the app, so nothing else to update.

### 3. Unchanged
Row hover actions, the bulk bar's set of actions, the api (no endpoint, migration, dependency or ADR).

## Tests
- Unit: `listKey` for `!` (scope, page, typing, modal, repeat, modifiers, IME, defaultPrevented); `spamAction` per view and
  its agreement with `actionsFor`.
- E2E (`apps/web/e2e/reader-spam.spec.ts`, desktop and mobile projects): open a conversation, click "Vsiljena pošta",
  see the toast (Undo, Blokiraj pošiljatelja), the thread is gone from the Inbox and in Junk on the server; the toolbar
  does not overflow; `!` does the same (desktop); Junk offers "Ni vsiljena pošta" once; Archive offers no spam action.

## Must not touch
`apps/api`, `apps/worker`, migrations, row hover actions.

## Acceptance criteria
- In the Inbox the open conversation's toolbar has "Vsiljena pošta"; one click moves it to Junk with the usual toast.
- `!` on the list or in the open conversation does the same.
- `pnpm lint && pnpm typecheck && pnpm test` and the new e2e pass.
