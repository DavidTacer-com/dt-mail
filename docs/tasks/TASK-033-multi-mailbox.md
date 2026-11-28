# TASK-033 — Multiple mailboxes in the web app
Depends on: TASK-030 (/mailboxes, /folders, /views, /identities), TASK-015, TASK-016, TASK-018; part 2 on TASK-007b
(stream A3: add mailbox, new password)
Read first: docs/technical/web.md; docs/technical/api.md §Account; docs/design/DESIGN.md; ADR-013, ADR-022, ADR-026

## Why (Owner, on prod)
"I'm missing easy adding of mailboxes and switching between them, like Gmail. And an All inboxes view where I see all
mail and can reply."

## Split (ADR-023, PRs ≤ ~1500 lines)
- **033-1 (PR #77, merged):** switcher, unified cues, per-mailbox counts, sender of replies and new messages.
- **033-2:** "Dodaj nabiralnik" dialog and "Vnesi novo geslo" on the A3 api (merged before 033-2 started),
  stack E2E "add bob's mailbox → All inboxes shows both → reply from bob's thread is sent from bob".

## Scope 033-1
1. **Switcher** in the sidebar, section "Nabiralniki" (a `nav`): "Vsi nabiralniki" first (default, only with more than
   one mailbox), then each mailbox with its colour square, address, inbox unread count (`GET /folders?mailboxId`),
   "Sinhronizacija …" while `syncState: syncing`, "Potrebno je novo geslo" for `syncState: error`. Choosing keeps the
   view; the URL carries the choice (`/mail/<view>?mailbox=<id>`, unified without it). The current entry has
   `aria-current="true"` (the folder link keeps `"page"`). Links, so keyboard and the mobile drawer work as before.
2. **Scope everywhere:** folder links keep `?mailbox=`; folder counts in scope come from that mailbox's folders
   (starred has no folder: no number); the list header shows the mailbox and an "Vsi nabiralniki" link. An unknown or
   foreign mailbox id in the URL goes back to All inboxes (the list waits for the mailbox list, so no 404 is fetched).
3. **Unified cues:** with more than one mailbox, every row in All inboxes starts its snippet line with the mailbox
   square and a short label (local part, the full address when two mailboxes share it); the accessible text is
   "Nabiralnik <address>". The thread view says "V nabiralniku <address>". The colour comes from new tokens
   (`tokens.marker`, 8 per theme, ≥ 3:1 on paper/surface/hover/selected), derived from the mailbox id (FNV-1a), the next
   free colour on a clash, so up to 8 mailboxes never share one.
4. **Sender:** reply / reply all / forward start from the thread's mailbox (existing `replyInit`); a new message starts
   from the scoped mailbox, in All inboxes from the default identity; the From selector shows the sender's colour.
   Counts of folders are refetched with the view counts after actions, sends and draft saves.

## Scope 033-2 (add mailbox, new password)
Contract: TASK-007b (`POST /mailboxes`, `PATCH /mailboxes/:id`, api.md §Account), merged in dev.
1. **"Dodaj nabiralnik"** at the end of the switcher opens a modal dialog (native `<dialog>`; full screen below 768 px):
   address + password ("Preverjam …" while the api checks the servers). 400 `server`/`unknown_server` → server step
   (IMAP and SMTP host, port, security; hosts suggested as `imap.<domain>`/`smtp.<domain>`, security follows the port;
   optional user name sent only when it differs from the address). `manual`/`known_server` or
   `manual.username`/`known_server` → sent again once without `manual`.
2. **Errors**, branched on code + details only, each on its field where there is one (`aria-invalid`, described by
   the message, focus moves there): wrong password (generic, no account oracle), invalid address, 20-mailbox limit,
   already added, host not allowed / not found / invalid, port, 429 with the wait from `Retry-After`, 503 dns / IMAP or
   SMTP unreachable / TLS, network. Back keeps the address; the password is read from the form at submit, never kept
   in state.
3. **After success**: toast, mailboxes/identities/counts/lists refetched; the new mailbox shows "Sinhronizacija …";
   `/mailboxes` is polled every 5 s while one is syncing (no live push yet, TASK-017), and lists and counts are
   refetched when a mailbox finishes. The new mailbox is a sender at once (From).
4. **New password**: a mailbox in `syncState: error` gets "Vnesi novo geslo" under its state line → dialog → `PATCH`
   `{ password }`; the same error handling.
5. Stack E2E: alice adds bob's mailbox → All inboxes shows both (row cues) → reply from bob's thread is sent from bob
   (Mailpit `From`, bob's Sent, not alice's).
6. One more design-review round covering the switcher and the dialogs (coordinator, after 033-1's round 3).
Not included: removing a mailbox (`DELETE` is TASK-023), editing the display name.

## Decisions already made (do not re-decide)
Mailbox scope through `mailboxId` (api.md); no new endpoint in this part; design A · Papir (ADR-026).

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, the mail frame/body components (stream C4),
`docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: marker assignment (stable, no clash up to the palette, wraps after), short labels, per-mailbox view counts;
  marker contrast in `packages/tokens`.
- E2E (`mailboxes.spec.ts`, desktop + mobile, mocked): switcher entries and counts, scoping across views and back,
  keyboard, row cues with distinct colours, unknown mailbox, reply From = thread's mailbox and changing it, new message
  From (unified vs scoped), sync error / syncing badges, one mailbox (no All inboxes, no cues).
- Screenshots: desktop + mobile, light + dark (`docs/tasks/TASK-033/`).

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int &&
pnpm test:e2e` pass.
