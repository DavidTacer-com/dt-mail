# TASK-033 feedback
Status: part 1 (switcher and All inboxes cues) DONE in a PR to `dev`, not merged by the stream. Part 2 (add mailbox,
new password) waits for the A3 contract.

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
