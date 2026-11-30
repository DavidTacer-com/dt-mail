# TASK-036 feedback
Status: DONE

## Models used (part — tier — subagent yes/no)
- Spec, ADR-052, migration, API, worker, web, tests, docs — high — no.
- Design review (independent reviewer of the screenshots, two rounds, a new agent each round) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
Recorded in the PR (one PR run: `verify`, `integration`, `images`, `e2e`). No deploy (dev is not deployed, ADR-019).

## What I implemented
1. Migration `0032_sign_in_identities` (expand-only): `mailboxes.sign_in` (backfill `= is_primary`), unique
   `mailboxes_tenant_sign_in_address` (tenant, lower(address)) where `sign_in`, unique `mailboxes_user_primary`
   (user_id) where `is_primary`, checks `not is_primary or sign_in` and `not (sign_in and manual)`, trigger
   `mailboxes_primary_signs_in` (a primary row always gets `sign_in`, also when written by code that does not know the
   column: a rollback image, test helpers).
2. Sign-in enters the account of the address's `sign_in` row (primary or earlier primary), same server profile, active
   user; a 23505 on either sign-in index answers like a wrong password.
3. `POST /api/v1/mailboxes/:id/primary { password }` (ADR-052 order: no-password refusals, limiter, profile check, IMAP
   login, then one transaction with the advisory lock on the address and the user row lock; `sign_in_taken` only after
   the password; credential replaced, paused mailbox resumed; audit `user.primary_mailbox_changed`; change records for
   both rows). `MailboxDto` gains `signIn` and `manual`; OpenAPI and client regenerated.
4. Removal clears `sign_in` of an earlier primary in the same transaction; the primary is still refused.
   `purgeMailboxData` refuses to delete a sign-in row and skips one with `keepMailbox`; `purgePausedMailboxes` selects
   only `not sign_in`.
5. Web: "⋯" → "Nastavi kot glavni" (further mailboxes not on a manual server), `MailboxDialog` kind `primary`, error
   mapping, success refreshes footer (`me`), group order and identities; remove confirm warns an earlier primary stops
   signing in; new primary explanation text; flag icon; fake api and e2e mock.
6. Sidebar: a row's unread count is hidden for "⋯" only on `:focus-visible` (it was any focus, which left the row blank
   after a dialog closed with focus back on "⋯"; seen in the design review).

## Files changed (path — why)
- `packages/db/src/migrations/0032_sign_in_identities.ts`, `migrations/index.ts`, `schema.ts` — the model.
- `packages/db/src/mailbox-purge.ts`, `apps/worker/src/maintenance/purge.ts` — guards.
- `apps/api/src/auth/sign-in.service.ts` — sign-in through any sign-in identity.
- `apps/api/src/account/mailboxes.service.ts`, `mailboxes.controller.ts`, `account.dto.ts` — the switch, DTO, removal.
- `packages/api-client/openapi.json`, `src/schema.ts` — regenerated.
- `apps/web/app/_components/MailboxMenu.tsx`, `MailboxDialog.tsx`, `Sidebar.tsx`, `Icon.tsx`; `_lib/add-mailbox.ts`,
  `remove-mailbox.ts`, `api/{types,live,fake,fixtures}.ts` — UI and client.
- `packages/i18n/src/{sl,en}.json` — texts.
- Tests: `apps/api/src/account/switch-primary.int.test.ts` (new), `account.int.test.ts`, `mailboxes.int.test.ts`
  (DTO fields); `packages/db/src/{constraints,mailbox-purge,migrate}.int.test.ts`; `apps/worker/src/maintenance/
  paused.int.test.ts`; web unit `add-mailbox.test.ts`, `remove-mailbox.test.ts`, `api/fake.test.ts`; e2e
  `switch-primary.spec.ts` (new), `remove-mailbox.spec.ts`, `screenshots.spec.ts` (new primary text),
  `many-mailboxes.ts`, `mock-api.ts`.
- Docs: spec, ADR-052, `technical/accounts.md`, `api.md`, `database.md`, `web.md`, this file.

## Deviations from the task (and why)
- Menu label "Nastavi kot glavni" instead of "Nastavi kot glavni naslov": the desktop menu panel is as wide as its row
  (the sidebar is a scroll container) and the longer label wrapped to two lines (design review round 1, High). The
  dialog title "Glavni naslov" carries the full meaning.
- Making a paused (`auth_failed`) mailbox primary is allowed: the typed password was just accepted, so it is stored and
  the mailbox resumes, as sign-in does.
- The primary-removal explanation text changed ("Glavnega naslova ni mogoče odstraniti. Najprej nastavite drug
  nabiralnik kot glavni naslov.") because the primary can now be changed.

## New dependencies
None.

## How to verify
- `pnpm test:int` — `switch-primary.int.test.ts` 9 tests (sign-in with new and old address → same user id, wrong
  password, refusals before login, `sign_in_taken`, foreign further mailbox untouched, removal, paused resume, two
  concurrency cases).
- `cd apps/web && npx playwright test e2e/switch-primary.spec.ts` — 6 (desktop + mobile).

## Test results (real outputs, counts)
Local, 2026-11-30, on this branch:
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` → "openapi.json and src/schema.ts are current".
- `pnpm test` → `Test Files 61 passed (61)`, `Tests 736 passed (736)`.
- `pnpm test:int` → `Test Files 1 failed | 53 passed (54)`, `Tests 1 failed | 471 passed (472)`. The failure:
  `sign-in.int.test.ts` "an existing account cannot be entered … a secondary mailbox": its setup turned a primary
  into a further mailbox by clearing `is_primary` only, which under ADR-052 leaves an earlier primary (still a sign-in
  identity). Setup now clears `sign_in` too (same assertion) → `Tests 19 passed (19)`.
  `switch-primary.int.test.ts` `Tests 9 passed (9)`; db `migrate`, `constraints`, `mailbox-purge` and worker
  `paused` → `Tests 27 passed (27)`.
- e2e (`npx playwright test`, desktop + mobile) → `1 failed`, `167 skipped`, `404 passed (6.2m)`. The failure:
  `remove-mailbox.spec.ts` keyboard test tabbed from "Ime pošiljatelja" straight to "Odstrani nabiralnik"; the new
  middle entry is now stepped through and asserted → `18 passed`, `2 skipped`. `switch-primary.spec.ts` → `6 passed`.

After merging `origin/dev` (#116 took migration 0031 and ADR-053, so this migration became `0032`), on the merged
tree: `pnpm lint`, `pnpm typecheck` clean, `pnpm api:check` current, `pnpm test` → `Tests 755 passed (755)`,
`pnpm test:int` → `Test Files 54 passed (54)`, `Tests 474 passed (474)`, e2e → `426 passed (6.5m)`, `178 skipped`
(desktop-only / mobile-only tests), none failed.

## Deliberate breaks
1. Sign-in back to `is_primary` only → `× switches the primary; the new and the old address both sign in …`
   (`expected 401 to be 200`: the old address is refused by the sign-in index rather than creating an empty account),
   `× another account's sign-in address cannot be taken …`, `Tests 2 failed | 7 passed (9)`. Restored → `9 passed`.
2. Paused purge without `not sign_in` (worker query and `purgeMailboxData` skip) → `× after 7 days purges only the
   cache of paused further mailboxes …` (`expected 2 to be 1`: the earlier primary was purged), `Tests 1 failed |
   2 passed (3)`. Restored → `3 passed`.
3. Removal without clearing `sign_in` → `× removal: … an old primary can be removed and its address then no longer
   enters this account` (`{ status: 'removing', sign_in: true }`), `Tests 1 failed | 8 passed (9)`. Restored →
   `9 passed`.

## Design review
Independent reviewer (design-review skill; screenshots of menu, dialog, error, success, sidebar after, both themes,
desktop 1440×900 and Pixel 7, with the existing "Ime pošiljatelja" dialog as reference). The web is product UI, so the
website-only parts of the skill (copy check, references sheet) did not apply.
- Round 1: **FAIL** (components 6). Required: menu entry wrapped (High) → shorter label; intro described the concept
  instead of the action and said "domena" → rewritten naming the address, future tense; footer not in the captures →
  recaptured scrolled to the footer after the toast; mobile toast over the drawer → capture artefact (the app closes the
  drawer before the dialog); "strežnik" in the error → "Geslo ni pravilno. Poskusite znova."; hint repeated the label →
  reworded.
- Round 2: **PASS** (hierarchy 8, composition 8, typography 8, colour 8, layout 8, components 8, responsive 7,
  accessibility 7, brand fit 8); all six round-1 changes done. Its Medium findings: (1) the "prodaja" row showed no
  count after the dialog closed → fixed (`:focus-visible`, item 6 above), recaptured; (2) a group tooltip left on screen
  in the mobile capture after a programmatic scroll → predates this task, not changed; (3, Low) address said three
  times → hint now "Za potrditev: geslo, s katerim se prijavite v ta naslov."

## NOT RUN
- Real mailbox / prod: never (rules).
- Rollback to the previous image after a switch: reasoned in ADR-052 (old primary address → 500 on sign-in through the
  unique index, never an empty account), not exercised.

## Docs updated
Spec, ADR-052, `technical/accounts.md`, `api.md`, `database.md`, `web.md`, this file.

## Open questions / risks
- An account can be entered through any of its sign-in addresses: as safe as its weakest sign-in mailbox (Owner's
  option B; removing an old address ends it). Stopping an address from signing in without removing the mailbox is
  future work.
- `mailboxes_tenant_primary_address` is now redundant; drop it in a later contract migration.
- Mobile: a group tooltip can stay visible after a programmatic scroll of the drawer (pre-existing).
