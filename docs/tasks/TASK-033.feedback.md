# TASK-033 feedback
Status: part 1 (switcher and All inboxes cues) merged (PR #77). Part 2 (add mailbox, new password) DONE in a PR to
`dev`, not merged by the stream.

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Code review (fresh context) — high — yes.
- Design review (independent reviewer per round, screenshots only) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## What I implemented (part 1)
- Sidebar "Nabiralniki" switcher (`nav`): "Vsi nabiralniki" + each mailbox with colour square, inbox unread count
  (`GET /folders?mailboxId`), "Sinhronizacija …" / "Potrebno je novo geslo"; `aria-current="true"` on the scope.
- Scope in the URL (`?mailbox=`) kept by every sidebar link; per-mailbox folder counts in scope (no starred count:
  starred is not a folder); unknown mailbox → All inboxes, the list waits for `/mailboxes` so no 404 is requested.
- All inboxes rows: colour square + short label before the snippet, accessible "Nabiralnik <address>"; thread view
  "V nabiralniku <address>"; composer From shows the colour.
- New message from a scoped mailbox starts from it; from All inboxes from the default identity; replies already
  started from the thread's mailbox (`replyInit`) — now covered by e2e.
- Tokens: `tokens.marker` (8 colours per theme, ≥ 3:1 on paper/surface/hover/selected), `--dt-marker-<n>`.
- `MailApi.folders(mailboxId)` (live, fake, e2e mock); `["folders"]` refetched wherever `["views"]` is.

## Files changed (path — why)
- `packages/tokens/src/index.ts`, `index.test.ts` — marker palette, CSS variables, contrast test.
- `packages/i18n/src/{sl,en}.json` — switcher states, cue texts; en "All inboxes".
- `apps/web/app/_lib/mailboxes.ts` (+ test), `use-mailboxes.ts` — colours, labels, per-mailbox counts.
- `apps/web/app/_components/{Sidebar,MailShell,ThreadList,ThreadView,Composer,MailboxMarker}.tsx` — UI.
- `apps/web/app/_lib/api/{types,live,fake,fixtures}.ts` — `folders`; `fixtureFolders`.
- `apps/web/app/_lib/{thread-actions,use-draft}.ts`, `SendTracker.tsx` — folder counts refetched.
- `apps/web/e2e/mailboxes.spec.ts` (new), `mock-api.ts` (`/folders`, `mailboxes` option), `shell.spec.ts`,
  `threads.spec.ts` (switcher is now a `nav`; "4 neprebrana" scoped to the list header), `screenshots.spec.ts`.
- `docs/technical/web.md`, `docs/design/DESIGN.md`, this spec and feedback, `docs/tasks/TASK-033/*.png`.

## Deviations from the task (and why)
- Split into 033-1 (this) and 033-2 (add-mailbox dialog, new password, stack E2E): the endpoint contract from A3 has
  not arrived yet; building the dialog against a guessed shape would be rework.
- Per-mailbox starred count is not shown: `GET /folders` has no starred, and `GET /views` has no `mailboxId`. If the
  Owner wants it, `GET /views?mailboxId=` is a small API change for stream A.
- Counts in a mailbox scope follow the server answer, not optimistically (unified counts stay optimistic).

## New dependencies
None.

## How to verify
`pnpm build && pnpm --filter @dt-mail/web exec playwright test mailboxes` — 18 tests (9 per layout) pass.

## Test results (real outputs, this session, 2026-11-28)
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm api:check` "openapi.json and src/schema.ts are current".
- `pnpm test`: Test Files 46 passed, Tests 419 passed (after review fixes).
- `pnpm test:int` (Docker, `env:up` + `env:seed`): Test Files 36 passed, Tests 328 passed.
- `pnpm build` exit 0; `pnpm test:e2e` (after review round 3 fixes): 165 passed, 65 skipped (layout-specific and screenshot tests), 0 failed.

## Deliberate breaks
1. Composer ignores `init.mailboxId` (always the default identity) and the sidebar folder links drop `?mailbox=`:
   `mailboxes.spec.ts` desktop → 3 failed, 6 passed:
   - "choosing a mailbox scopes every view…": Expected `/mail/sent?mailbox=…0102`, Received `…/mail/sent`.
   - "a reply in All inboxes is sent from the thread's mailbox…": Expected `…0102`, Received `…0101`.
   - "a new message starts from the default identity…": Expected `…0103`, Received `…0101`.
   Restored → 9 passed.

## NOT RUN
- Stack E2E (`apps/web/e2e-stack`) "add bob's mailbox …" — part 2, needs A3's add-mailbox endpoint.

## Docs updated
`docs/technical/web.md` §Multiple mailboxes, `docs/design/DESIGN.md` §Components, spec `TASK-033-multi-mailbox.md`.

## Review round 1 (code, fresh context): no must-fix, 9 nits
Fixed: one-mailbox test waits for the switcher first; row label asserted exactly and its colour compared with the
switcher; marker order unit test; unknown mailbox keeps `?thread=`; links keep the asked scope while `/mailboxes`
loads (data still only for a confirmed mailbox); a single mailbox is marked current; `/folders` queries recorded and the
unknown id asserted absent. Kept: optimistic counts in a mailbox scope (documented); en "All inboxes" (spec wording).

## Design review (independent reviewer per round, screenshots only)
- Round 1 — FAIL: dark markers pastel and one yellow-green beside the unread lime; All inboxes scope not stated in the
  header; switcher not aligned with the folder column; two red messages for one failing mailbox; row label merged into
  the snippet; rows < 44 px; folder and mailbox used the same selected pill; missing evidence. All fixed: muted dark
  palette + unit test "every marker hue ≥ 40° from the brand lime" (deliberate break: `#B5C26C` → "hue 69°: expected
  16.8 to be ≥ 40", restored → 11 passed), scope line under the title, 20 px marker column, ink bar for the mailbox
  scope, `min-h-11`, label 600 chipInk, footer no longer repeats a failure, more captures.
- Round 2 — FAIL (4 Medium): state line wrapped on desktop, squares centred on two-line rows, dusty rose in dark,
  footer repeated "syncing". Fixed: rows as a grid (square and count on the address line), state on one line, clay,
  footer quiet while a mailbox has its own state.
- Round 3 — **FAIL** (3 Medium): slot 8 still rose-like in dark (too close to danger) and berry in light; footer
  "Sinhronizirano" shown next to a syncing/failing mailbox; uneven spacing around "·" in the scoped header. Fixed after
  the round (slot 8 → umber `#7A5236` / `#C4946A`, hue 25°/28°; footer only when every mailbox is in sync; separate dot
  with even gaps) and recaptured, **not re-reviewed** (the skill allows three rounds). The reviewer wrote that with these
  three fixed it would pass. Remaining note from my own look: dark ochre (info) and umber (prodaja) are close in hue;
  the labels tell them apart.

## Open questions / risks
- More than 8 mailboxes share colours (labels still differ).
- One `/folders` request per mailbox for the switcher counts; fine for a handful of mailboxes.

## Suggested commit message
`feat(web): mailbox switcher and All inboxes cues (TASK-033-1)`

---

# Part 2 — add mailbox, new password (TASK-033-2)

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C5).
- Code review (fresh context) and design review (independent reviewer, screenshots only) — high — yes.

## What I implemented
- `MailboxDialog.tsx`: one native modal `<dialog>` (page behind inert, Escape closes unless a check runs, focus back to
  the opener; full screen below 768 px). Add: address + password → `POST /mailboxes`; `unknown_server` → server step
  (IMAP/SMTP host suggested from the domain, port, security following the port, optional user name sent only when it
  differs); `known_server` (also `manual.username`) → sent once more without `manual`. New password: `PATCH
  /mailboxes/:id { password }` from "Vnesi novo geslo" under a mailbox in `syncState: error`.
- `_lib/add-mailbox.ts`: `mailboxOutcome` (every code/detail of the contract → server step, resend, or a message on a
  field), `addMailboxInput`, `manualDefaults`, `tlsForPort`. Field messages are the field's description and sit under
  it (focus moves there); the rest on the dialog's line. 429 shows the wait from `Retry-After`. The password is read
  from the form at submit, never held in React state.
- After success: toast; `mailboxes`, `identities`, `views`, `folders`, `threads` refetched; `useMailboxes` polls every
  5 s while a mailbox is `syncing` (no push before TASK-017); `MailShell` refetches lists and counts when one finishes.
- Fixtures `MailboxStore` (add/new-password rules for the fake api and the e2e mock), mock `POST`/`PATCH /mailboxes`
  with recorded writes and a forced-error option.
- Stack E2E (last test): alice adds bob's mailbox through the dialog; All inboxes shows a message only bob has, with
  bob's mailbox cue, next to alice's threads; the reply from it is sent from bob (Mailpit raw `From`, To = the sender,
  bob's Sent has it, alice's not). `playwright.stack.config.ts` also copies `public/` (favicon PR).

## Deviations
- No display-name editing and no removal (`DELETE` is TASK-023), as agreed.

## Test results (real outputs, this session, 2026-11-28)
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm api:check` "current"; `pnpm build` exit 0.
- `pnpm test`: Tests 457 passed after the review fixes (442 before).
- `pnpm test:e2e`: 214 passed, 0 failed after the review fixes (185 before; `add-mailbox.spec.ts` 10 per layout).
- `STACK_E2E_RESET=1 pnpm test:e2e:stack`: 7 passed (1.4 m), incl. "bob's mailbox added as a second mailbox …" (17.1 s).

## Deliberate breaks
1. `mailboxOutcome` maps `unknown_server` to a generic error → `add-mailbox.spec.ts` desktop: 3 failed (server step,
   host errors, wrong password on the server step), 6 passed. Restored → 18 passed.
2. Composer ignores `init.mailboxId` → stack test "bob's mailbox …" failed: `Expected substring: "bob@dt-mail.test"`,
   `Received string: "alice@dt-mail.test"` (the From of the reply). Restored → passes in the full stack run above.

3. Focus effect removed (`useFocusError`) → `add-mailbox.spec.ts` desktop: 5 failed (`toBeFocused`), 5 passed. Restored
   → full e2e 214 passed.
4. Old ochre/clay pair put back in the marker palette → "every two mailbox markers can be told apart": `#793D23 vs
   #7A5236: 7°, 1.23:1: expected false to be true`. Restored → 13 passed.

## Review round 1 (code, fresh context): 4 must-fix, 8 nits
- Fixed: `manual`/`known_server` and `manual.username`/`known_server` mean the typed host or login name is a known
  provider's (not "the address is known after all") → a message on that field, the server step keeps its values (the
  resend loop is gone); focus moves in an effect after the render that shows the field (a hidden field could not take
  focus), an address error returns to the first step; `Field`/`Select` use `htmlFor` with message and hint outside the
  label (description, not name); the answer of an add is put into the mailbox list before refetching, so a first sync
  that ends early is still followed; one `Idempotency-Key` per request body (a SHA-256 digest is compared, never the
  password), 409 refetches the list; new-password wording (`passwordRefused`, `serverNotAllowed`, `otherPassword`);
  answers after the dialog closed are ignored and `busy` resets; `autoComplete="new-password"`; selects have names;
  Slovenian wording of three strings; local-environment doc says 7 tests; tests for focus, Back + resubmit, keys.
- Kept: focus after close goes to the body when its opener is gone (the new-password button after success, the
  drawer on phones); the 503 `tls` branch stays (in the A3 contract message, harmless if never sent).

## Design review (independent reviewer per round, screenshots only)
- Round 1 — FAIL (2 High, 5 Medium): ochre and clay indistinguishable; phone dialogs were stretched desktop modals;
  sidebar foot cut at 1440×900; curved current bar; three serif headings on the server step; no scroll cue; the 2×2
  icon repeated colours. Fixed: new palette (neighbouring hues alternate a darker and a lighter step) and a unit test
  over all 28 pairs per theme (≥ 30° hue or ≥ 1.4:1 apart); `Frame` (close button, top left on phones, the step as the
  one Literata title, scrolling body, actions pinned with a shadow while more is below, safe-area padding); sidebar
  bottom padding + e2e that the foot is reachable with ≥ 16 px; straight bar (`rounded-l-none`); group heads in Source
  Sans; `AllMarker` fills up with unused palette colours. Port stays a select (the api accepts only those ports).

- Round 2 — FAIL (5 Medium): group heads like field labels, scroll cue invisible in dark, sidebar foot read as
  clipped, 2×2 cells unequal, new-password dialog without the mailbox's square. Fixed: group heads 17 px bold with more
  space, a body fade into the footer plus a darker dark-theme shadow, 13 px block of 6 px cells and 1 px seams, square
  + address under the title.
- Round 3 — **FAIL** (2 High, 2 Medium): my round-2 sidebar fix (a pinned foot with a fade) hid "+ Dodaj nabiralnik" on
  desktop and cut prodaja's state line in the phone drawer; the selects used the browser's chevron; the current mailbox
  read weaker than the current folder. Fixed after the round, **not re-reviewed** (three rounds): the foot is no
  longer pinned and the switcher is tighter (section gap 16 px, mailbox rows 40 px on desktop and 44 px in the drawer,
  "Vnesi novo geslo" closer to its state line), an e2e checks that the needs-password state, "Vnesi novo geslo" and
  "Dodaj nabiralnik" are in view without scrolling in both layouts (deliberate break: 76 px more padding at the top →
  mobile `Expected: <= 839, Received: 841.375`; restored → passes); the app's line chevron on the selects; the current
  mailbox gets the selected fill as well as its bar; the new-password text no longer repeats the address.
- Final local checks after round 3 fixes: lint 0, typecheck 0, `pnpm test` 457 passed, `api:check` current, build 0,
  `pnpm test:e2e` 216 passed, 0 failed.

## NOT RUN
- `pnpm test:int`: no api, worker or db change in this part (CI runs it).
