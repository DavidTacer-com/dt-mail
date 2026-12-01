# TASK-018h — Delete in Osnutki discards the draft only (hotfix, data safety)
Depends on: TASK-018 (drafts API, `draft.remove`), TASK-023-1 (delete forever, `expungeLocally`), TASK-034/034c (hover
actions), TASK-021b (list keys), TASK-013c (role folders)
Read first: docs/00-MANIFEST.md; docs/03-DECISIONS.md (ADR-033, ADR-045, ADR-053, ADR-064); docs/technical/api.md
§Thread and message actions; docs/technical/web.md §Delete forever, §Delete in Drafts

## Goal
Prod bug (Owner, 2026-12-01), view "Osnutki": the row of a conversation with a reply draft offered the usual hover
actions. He clicked Izbriši. The draft stayed ("izgine pa pride nazaj": the row went and came back) and the
conversation's received messages went from Prejeto to Smetnjak ("zginil ta mail iz prejeto").

Cause (confirmed in the code): the web sent the thread action `trash` from Drafts as from any view. The api's rule for
`trash` (`MOVES.trash.takes`, `apps/api/src/mail/actions.service.ts`) moves every location of the thread **except**
Drafts. So in Drafts "delete" moved the whole conversation to Trash and left the draft; the optimistic update took the
row out of Osnutki (`staysInView("drafts", "trash")` is false), the refetch brought it back because its draft was still
in Drafts.

## Scope
### 1. API
- Thread action `discardDrafts`: only the threads' drafts go, for good — locations in a Drafts folder, or `\Draft` in a
  folder other than Trash and Junk (the Drafts view's rule). Locally at once (`expungeLocally`: location gone, orphan
  message deleted, thread refreshed, change records) with `pending_expunges` + `writeback.expunge` for the IMAP copies.
  The caller's own `drafts` rows linked by `messages.draft_id` are deleted as `DELETE /drafts/:id` does it
  (`deleted_at`, `draft.remove` with dedupe `draft:<id>`, a `draft` delete change record). A draft with a scheduled or
  running send → 409 `threadIds` / `sending`, nothing changes. `undo: null`.
- Guard: optional `view` in the body; `view: "drafts"` with any move (`archive`, `trash`, `spam`, `moveToInbox`,
  `untrash`, `notSpam`, `move`) → 400 `action` / `not_in_drafts`, nothing changes. Flags stay allowed.
- OpenAPI and the generated client regenerated.

### 1b. Actions × views matrix (coordinator, 2026-12-01)
- `action-matrix.int.test.ts`: trash, archive, spam, move, untrash, notSpam, discardDrafts × inbox, drafts, sent, trash,
  junk, starred, unread, a domain group, All inboxes, the assistant (no view); threads Inbox + Sent + Drafts, Inbox +
  Trash and Junk + Sent.
  Each cell asserts where every message is afterwards.
- Found and fixed: `move` to a folder took a message already in Trash or Junk out of it. Trash and Junk copies now
  stay, like Sent and Drafts.

### 2. Web
- `deleteAction(view)`: `discardDrafts` in Drafts, `deleteForever` in Trash, `trash` elsewhere. In Drafts: hover actions
  `discardDrafts`, read state, star; bulk bar the same; reading-pane toolbar without the move button and with
  "Zavrzi osnutek"; Backspace/Delete discard. Archive, Spam, Move are not offered in Drafts.
- Undo vs confirm (ADR-064): **confirm dialog** before every discard (no undo exists), shared with delete forever.
- Every thread action sends the list's view (`countView`); search results send none.
- sl/en texts.

### 3. Recovery for the Owner (no code)
His received messages are in Smetnjak as ordinary trashed mail; nothing was deleted. In DT Mail:
1. Open **Smetnjak** (in the mailbox where it happened, or All inboxes).
2. Hover the conversation's row and click **Obnovi** (or tick the rows and press **Obnovi** in the bar above the list).
3. The received messages go back to **Prejeto**, his own replies to **Poslano**; the draft never left **Osnutki**.
4. Then, to remove the draft, open **Osnutki** and use **Zavrzi osnutek** (after this release).
The api path is `untrash`, covered by `actions.int.test.ts` ("trash takes everything but Drafts; untrash brings received
mail to Inbox and the user's own to Sent") and here by `discard-drafts.int.test.ts` (recovery case). Works as long as
the messages are still in Trash (Empty Trash / delete forever would remove them for good).

## Decisions already made (do not re-decide)
ADR-064 (this task). Moves and placeholders (ADR-033), delete forever path (ADR-045), draft change records (ADR-053).
Not in scope: how quote-only drafts are created and how drafts affect thread ordering (stream B9).

## Tests
- Integration (`apps/api/src/mail/discard-drafts.int.test.ts`): thread with Inbox + Sent + reply draft, discard from
  Drafts → Inbox/Sent unchanged (no placeholder, no pending move), draft location and message gone, expunge queued,
  `draft.remove` queued, draft row deleted, change record, not back in Drafts on refetch, still in Inbox; a foreign
  client's draft and a `\Draft` copy outside Drafts discarded, Trash untouched; no drafts → no change; every move with
  `view: "drafts"` → 400 and nothing moves, trash from Inbox still works; draft being sent → 409; another user → 404;
  recovery by `untrash`.
- Unit (web): `quickActions`/`actionsFor`/`deleteAction` in Drafts and elsewhere, `staysInView` for `discardDrafts`,
  the optimistic rule against the fake store, error text for `sending`.
- E2E (mock api, `e2e/drafts-discard.spec.ts`): hover, bulk bar, Backspace/Delete + toolbar; cancel sends nothing;
  confirm sends `discardDrafts` with `view: "drafts"` and no move; gone after a reload; the thread stays in Prejeto.
- Stack E2E (`e2e-stack/beta.spec.ts`): reply draft appended to IMAP Drafts, discarded from Osnutki → the Drafts copy
  is gone on the server, the INBOX message stays, nothing in Trash.
- Deliberate breaks: guard off; discard filter widened to Inbox; web Delete in Drafts back to `trash`.

## Must not touch
Draft creation and thread ordering (B9), the sync passes, other actions' rules.

## Allowed dependencies
None new. No migration.

## Acceptance criteria
- Deleting in Osnutki by any path never changes a non-draft location; the draft is gone and does not come back.
- A move sent with `view: "drafts"` is refused.
- The Owner's trashed messages come back with Obnovi.
