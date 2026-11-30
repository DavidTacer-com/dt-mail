# TASK-018e — Reply opens the docked composer, like forward
Depends on: TASK-018 (composer), TASK-018d (forward in the docked window), TASK-038 (signature follows Od)
Read first: docs/technical/web.md §Composer; ADR-030

## Goal
Owner on prod, 2026-11-30: "Posreduj" opens the docked window at the bottom right and he likes it; "Odgovori" still
opens the old inline box under the message. Reply must behave like forward.

## Scope
- "Odgovori" and "Odgovori vsem" open the same docked composer as "Novo sporočilo" and forward: minimise, expand/dock,
  close, full screen on a phone. Several windows follow the existing rule (`MAX_WINDOWS`, oldest saved one gives way).
- To prefilled; subject "Re: …" without doubling (unchanged `replySubject`); the quoted original ("Dne … je … napisal:")
  stays an editable blockquote in the body (unlike forward's read-only part).
- Focus goes to the start of the body (the empty first line), above signature and quote.
- Od is the thread's mailbox. The signature is inserted above the quote: empty line, signature, quote. Changing Od swaps
  the signature while the block is still exactly as inserted (TASK-038 rule, now with the quote as the fixed tail).
- Threading is unchanged: the draft carries `replyToMessageId`; the api derives In-Reply-To/References from it.
- The inline reply box is removed (`inline` window flag, `InlineComposers`, `openThread`, inline layout, undo reopen
  under the conversation). A reply draft found on a thread ("Nadaljuj z urejanjem") or opened via Osnutki already used
  the dock and stays so; an undone reply reopens in the dock.
- Reply buttons stay visible under the message while the window is open (as for forward).

## Not in scope
API, migrations, ADRs; reply behaviour other than where it is written.

## Tests
- Unit: `replyInit` → `draftInput` carries `replyToMessageId`, no `forwardOfMessageId`.
- E2E (`compose.spec.ts`, desktop + mobile): reply opens a dialog with To, Re: subject, quote, caret at body start,
  signature between caret and quote, dock bottom right / expand / dock on desktop, full screen on a phone; no editor in
  the thread; Od change keeps the quote; draft reopened from Osnutki in the dock. Updated: `list-keys`, `send` (undo
  reopens the docked window), `mailboxes`/`domain-view` (already via dialog), `screenshots`.
- Stack E2E (`beta.spec.ts`): reply from the docked window, Mailpit receives `In-Reply-To` of the original (existing
  assertions, now through the dialog).

## Acceptance criteria
Reply looks and behaves like forward; no inline box anywhere; checks green; screenshots in `docs/tasks/TASK-018e/`
(desktop/mobile, light/dark). Design review: spacing, rule and muted attribution of the quote match the composer;
signature sits above the quote; nothing overlaps the dock on phone.
