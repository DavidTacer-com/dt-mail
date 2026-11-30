# TASK-021b feedback
Status: DONE (stream C14).

## Models used (part — tier — subagent yes/no)
- Plan, implementation, tests, docs — high — no (lead session).
- Design review of the focus/highlight styling (independent reviewer, screenshots + DESIGN.md only) — high — yes.

## Pipeline
PR run: see the PR. No deploy (ADR-019).

## What I implemented
- `_lib/list-keys.ts`: pure guards and moves. `whereIs` (page / scope / typing / elsewhere), `listKey` (the seven keys;
  null while typing, in a dialog or composer, outside the panes, with a modal open, with any modifier incl. Shift,
  during IME composition, after `preventDefault`, and for auto-repeated Backspace/Delete), `moveTo`, `nearEnd`.
- `ThreadList`: one document `keydown` listener. ↑/↓/Home/End move real focus to a row's link and scroll it into view;
  side by side (`SIDE_BY_SIDE`) the thread opens with `router.replace` and keeps focus on the row
  (`useListOrder.advanced`); near the end of the loaded rows the next page loads (`wantMore` retries until it arrives).
  Backspace/Delete trash the selection, else the focused row, else the open thread, through `onRemove` (TASK-035-1)
  and the undo toast; nothing in Trash. Escape below 1280 px closes the conversation, focus on its row. Roving
  tabindex over the rows' links (`roving`, follows focus within the list).
- Row focus: inset 2px ink ring on the `<li>` while its link has `:focus-visible`, plus the hover background; the
  link's own outline off (it touched the text and clipped the time in the first screenshots).
- "Izbriši" (toolbar, row hover, bulk bar): Tooltip shortcut "⌫" (`TRASH_KEY`), `aria-keyshortcuts="Backspace Delete"`.
  The toolbar's Delete tooltip now shows on wide screens too (its label is visible there; the tooltip carries the key).
- `MailShell`: `data-list-keys` on `<main>`; `onClose` to the list. `Composer`: `data-composer` on both roots.
  `Tooltip`: `shortcut` accepts `undefined`.
- `ThreadView`: a view that finishes loading while another thread is being opened by the keys (or an advance) no longer
  takes focus to its subject (seen in e2e: pressing ↓ quickly dropped focus to `<body>`).

## Deviations
- `quick-actions.spec.ts`: the Delete tooltip text is now "Izbriši⌫".
- `thread-view.spec.ts` "focus lands on the subject …": on phones Escape now closes the conversation (spec item 4);
  the test asserts that, and the old check on desktop.
- No new strings (none needed: the row's link name is announced on focus; the key hint is a glyph).
- Design review note done: DESIGN.md records the inset ring as the one exception to "offset 2 px"; the hover bar's fade
  ends in the selected colour on the open row too (`group-data-open:to-selected`).

## Test results (this session, 2026-11-30)
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm test`: 62 files, 752 tests passed (`list-keys.test.ts` 19).
- `pnpm build` exit 0.
- `list-keys.spec.ts`: 72 passed over `--repeat-each 6 --workers 6` (12 tests × 6; desktop 10, phone 2 per repeat,
  the rest skipped by layout).
- Full `playwright test`: 410 passed, 1 failed, 177 skipped (6.4 min). The failure was a test race in `list-keys.spec`
  ("Delete on a focused row": a key pressed before the click's navigation committed); it reproduced 2 times in 10
  under load. The test now waits for the open conversation. Final full run: see the PR.

## Deliberate breaks
1. `whereIs` no longer recognised text entry, dialogs or composers (`el.closest("[data-never]")`) →
   `list-keys.test.ts`: 2 failed ("text entry … is typing", "dialogs and composers are shielded"); `list-keys.spec.ts`
   "never while typing": failed (`Expected substring: not "Qqab"`: the Backspace in the TipTap reply was taken by the
   list). The sender-name dialog test still passed with this break: the modal guard (`dialog[open]`) is a second,
   independent guard. Restored → 19 unit and 11 e2e passed.

## Design review
Independent reviewer, round 1: **PASS** (visibility 9, consistency 8, composition 8, accessibility 9). Ink ring about
13:1 against the selected/hover fills in both themes; not clipped at 1440 px, 1024 px or on the phone; "Izbriši ⌫"
legible. Notes: record the inset offset in DESIGN.md (done); fade to the selected colour on the open row (done); the
ring covers the 1 px dividers of the focused row (accepted).
Screenshots: `docs/tasks/TASK-021b/` (desktop, 1024 px, phone; light/dark; Delete tooltip).

## NOT RUN
- `pnpm test:int`, stack E2E: no api/worker/db change.

## Docs updated
Spec `TASK-021b-list-keys.md`, `docs/technical/web.md` §Thread list and §List keys, `docs/design/DESIGN.md` §Focus.

## Open questions / risks
- In the reading pane ↑/↓ no longer scroll the conversation (they step through threads, as asked); wheel, Space and
  Page Up/Down still scroll. Keys pressed inside a message body (its iframe) do not reach the list.
- Opening by the arrows marks each passed thread read (as any opening, and as Outlook does without a reading delay).
