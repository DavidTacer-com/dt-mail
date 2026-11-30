# TASK-016g — Act on any message of a conversation
Depends on: TASK-016 (thread view), TASK-018d (forward), TASK-018e (reply in the docked composer), TASK-034 (Tooltip),
TASK-034c (star), TASK-021b (list keys)
Read first: `TASK-016-thread-view.md`, `TASK-018d-forward.md`, `TASK-018e-reply-docked.md`, `TASK-034c-row-star.md`,
`TASK-021b-list-keys.md`; docs/technical/web.md §Composer

## Why (Owner, on prod, 2026-11-30)
In a conversation reply and forward are only under the LAST message. He wants to act on any message, as Gmail does:
on the header row of an expanded message the date with time, a reply arrow and a "⋮" menu.

## Behaviour
- **Header row** of every expanded message (not of a draft), right-aligned after the sender:
  - the date as "ned., 29. nov., 09:12 (pred 1 dnevom)" (weekday, day, month, time, the year only when it is another
    one; relative time by `Intl.RelativeTimeFormat`, largest whole unit); on a phone the short date as before;
  - **Odgovori** icon button (`aria-label` "Odgovori: <sender>", Tooltip "Odgovori"), 36 px, 44 px on a phone;
  - **⋮** (`aria-label` "Več dejanj: <sender>", `aria-expanded`, Tooltip) opening a small panel with **Odgovori vsem**
    (only when there is somebody else to write to) and **Posreduj**. A disclosure of buttons like the mailbox options,
    not an ARIA menu: focus moves to the first item, Escape closes it and returns to "⋮" (and does not also close
    the conversation on a phone), a click outside or focus leaving closes it. **Phone:** the panel is a sheet at the
    bottom of the screen (full width, 44 px rows, backdrop, safe-area padding).
- **Acting on a message.** The three actions use THAT message: To/Cc computed from it (`replyInit`), the quote is
  its body ("Dne … je … napisal:"), `replyToMessageId` is its id (the api derives In-Reply-To/References from it),
  forward calls `POST /messages/:id/forward` with its id. The same code now serves the bar below the latest message
  (`useMessageActions`); those buttons are unchanged and still act on the latest message.
- **Reply all** is offered when there is another recipient: for a message from somebody else its To and Cc minus
  oneself and the sender (as before); for one's own message its Cc (its To is the reply's To). The bar under the
  latest message uses the same rule, so it now also shows "Odgovori vsem" under an own message that has Cc.
- **Collapsed rows** (sender, snippet, date) open on click as before and have no actions. New "Razširi vse" next to the
  message count in the thread header while some message is still collapsed.
- **Accessibility:** names above, Tooltip (shown on hover and keyboard focus, never on touch), every control is a real
  button in the tab order; the date is a `<time>`.

## Left out (recorded)
- **Star per message:** the data model has `\Flagged` per message but the api's actions (`POST /threads/actions`, ADR-031)
  work on whole threads; a per-message star needs a message-level action in the api. The thread star stays in the
  toolbar.
- **Označi kot neprebrano od tu naprej, Natisni, Prikaži izvirnik:** optional in the request; the first needs a
  message-level unread action (as the star), the second a print stylesheet for the frame, the third an endpoint
  returning the raw source. Each is its own task.
- "r" for the focused message (not required).

## Not in scope
Api, ADRs, migrations (none). Compose and send behaviour.

## Tests
- Unit (`format.test.ts`): relative time in sl/en, "now", never the future; date format with and without the year.
- E2E (`message-actions.spec.ts`, desktop + phone project, mocked api, fixture thread with four messages and Cc on
  the middle two, Marko / me / Marko / Marko): only open messages have actions and "Razširi vse" opens the rest;
  reply to the 2nd message shows its To and quote, the draft and the send carry its id as `replyToMessageId`, the bar
  below the last still quotes the last; reply all from the 3rd has its To and both Cc; the menu opens with Enter,
  focus goes in, Escape returns focus; no "Odgovori vsem" where there is nobody else; forward from the 3rd calls the
  endpoint with its id and the draft is `forwardOfMessageId` of it; phone sheet at the bottom, full width, 44 px rows.
- In-Reply-To on the wire follows from `replyToMessageId`, which the api turns into the header; the stack E2E
  (`beta.spec.ts`, "reply: Mailpit receives it, threaded") covers that path unchanged. A stack test replying from a
  middle message was not added: the mocked e2e asserts the id the api receives, the worker's send tests (`send.int.test.ts`, `drafts.int.test.ts`) the header.
- Screenshots light/dark, desktop/phone: `docs/tasks/TASK-016g/` (`TASK_SHOTS=1`).

## Acceptance criteria
Reply, reply all and forward work from every expanded message and act on it; the bar under the last message is as
before; checks green; screenshots; design review done (feedback file).
