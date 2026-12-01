# TASK-018g — Hotfix: opening a reply never stores a draft
Depends on: TASK-018 / 018e (composer, docked reply). Related: TASK-018f (thread order; PR #150).
Read first: docs/technical/web.md §Composer, `apps/web/app/_components/RichEditor.tsx`, `apps/web/app/_lib/use-draft.ts`

## Goal
Owner on prod, 2026-12-01: quote-only reply-all drafts ("Dne … je … napisal:" and the quote, no own text) appeared in two
threads he had only read (08:12 and 08:44) and moved the threads to the top of Prejeto (TASK-018f). Opening a composer must
never persist a draft until the user changes something.

## Cause (reproduced on the dev build in the web e2e harness)
When a reply's body ends with the quote, TipTap normalises the document while the editor is being created (it appends an
empty paragraph after the blockquote) and emits `onUpdate` **before** `onCreate`. `RichEditor` passed it on as a change, so
`useDraftSave` marked the window dirty before its starting content was recorded; a reply has its To and `Re:` subject
prefilled, so the "empty message" rule did not hold and the quote-only draft was POSTed 1.5 s after opening (or at once on
close). Debug log of the dev build: `CHANGE NO-START "<p></p><blockquote>…</blockquote><p></p>"` from
`Object.onUpdate`, then `START dirty=true`, then `POST /drafts`. Whether it happens depends on the quoted body, which is why
the reply test on another fixture thread did not show it.

## Scope
- `RichEditor`: updates before `onCreate` are ignored; `onCreate` reports the normalised content as the start.
- `useDraftSave.start`: the starting content is never an edit (`dirty = false`).
- No api, no migration, no ADR (a bug fix of TASK-018's rule "an untouched message is never stored").

## Tests
- E2E (`message-actions.spec.ts`, desktop + mobile): reply from the bar and from an earlier message's own button on the
  fixture conversation whose quote ends the body: no draft write after the autosave pause and after Escape; a typed letter
  is still saved. The existing "reply to the 2nd message" test asserted the bug (an untouched reply autosaved); it now types
  first.

## Acceptance criteria
Opening "Odgovori", "Odgovori vsem" or a message's own reply and closing it without writing leaves no draft; anything typed
is saved as before. Checks green.
