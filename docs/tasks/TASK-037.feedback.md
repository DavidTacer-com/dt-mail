# TASK-037 feedback
Status: DONE

## Models used (part — tier — subagent yes/no)
- Spec, API, worker, web, tests, docs — high — no.
- Design review (independent reviewer of the screenshots) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
Recorded in the PR (one PR run: `verify`, `integration`, `images`, `e2e`). No deploy (dev is not deployed, ADR-019).

## What I implemented
1. "Ime pošiljatelja" as the first entry of every mailbox row's "⋯" menu → a dialog (third kind of `MailboxDialog`)
   with one field, saved through `PATCH /mailboxes/:id { displayName }`; empty → null. sl + en.
2. API: `displayName` (add and PATCH) refuses control characters and U+2028/2029 (`single_line`); the API did not check
   this before (only `@dt-mail/mime` refused it at send time, so a bad name failed every send).
3. Composer: "Od" shows `Name <address>` in the single-identity line and in every option (`senderLabel`); "Zadeva" has
   the Od/Za divider (light and dark, see screenshots).
4. Default name (included, not left out): migration 0030 `display_name_seeded_at`; the worker fills an empty name once
   from the From name of the newest own message in Sent after Sent's first batch; never over a name the user set or
   cleared (ADR-050).
5. From encoding: the existing nodemailer path RFC 2047-encodes non-ASCII names; now covered by a worker test and the
   stack E2E.

## Files changed (path — why)
- `apps/api/src/account/account.dto.ts` — `@SingleLine()` on `displayName` (add, PATCH).
- `apps/api/src/account/mailboxes.service.ts` — a user's name marks `display_name_seeded_at`.
- `packages/db/src/migrations/0030_display_name_seed.ts`, `index.ts`, `schema.ts` — the seed marker.
- `apps/worker/src/mailbox/sender-name.ts`, `runner/sync-runner.ts` — the one-time seed in the sync cycle.
- `apps/web/app/_components/{MailboxMenu,MailboxDialog,Composer,Icon}.tsx`, `_lib/sender-name.ts`, `_lib/add-mailbox.ts`,
  `_lib/api/fixtures.ts` — menu entry, dialog, Od label, subject divider, `person` icon, mock api rule.
- `packages/i18n/src/{sl,en}.json` — 11 keys each.
- Tests: `apps/api/src/account/mailboxes.int.test.ts`, `apps/worker/src/mailbox/sender-name.int.test.ts`,
  `apps/worker/src/jobs/send.int.test.ts`, `apps/web/app/_lib/sender-name.test.ts`, `apps/web/e2e/sender-name.spec.ts`,
  `apps/web/e2e/remove-mailbox.spec.ts` (menu's first entry changed), `apps/web/e2e/screenshots.spec.ts`,
  `apps/web/e2e-stack/beta.spec.ts`.
- Docs: spec, ADR-050, `docs/technical/{accounts,database,sync-engine,web}.md`, screenshots `docs/tasks/TASK-037/`.

## Deviations from the task (and why)
- A migration was needed (0030) for "only once": without a marker the worker could not tell "never seeded" from "the
  user cleared it". Expand-only.
- Existing mailboxes without a name (the Owner's) also get the seed once after the release; with a name they are left
  alone.
- `remove-mailbox.spec.ts` expected "Odstrani nabiralnik" to take focus when the menu opens; it is now the second entry,
  so the test now expects "Ime pošiljatelja" first and Tab to Remove (behaviour change by this task, not a weakening).

## New dependencies
None.

## How to verify
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` — green.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — green.
- `pnpm --filter @dt-mail/web test:e2e` and `STACK_E2E_RESET=1 pnpm test:e2e:stack` — green.

## Test results (real outputs, this session)
- `pnpm test`: `Test Files 61 passed (61)`, `Tests 727 passed (727)`. lint, typecheck exit 0; `api:check`: current.
- Targeted integration (api mailboxes, worker send, worker sender-name): `Test Files 3 passed (3)`, `Tests 41 passed (41)`.
- `pnpm test:int` (full): `Test Files 53 passed (53)`, `Tests 455 passed (455)`.
- Web e2e (mock api), new spec: `6 passed`. Full run after the final build: `376 passed, 167 skipped, 1 failed` — the
  failure was `shell.spec.ts:207` (`meCalls` 3 vs ≤ 2, sign-in timing, unrelated; it passed in the run before);
  re-run of `shell.spec.ts`: `25 passed`. Remove-mailbox + sender-name + mailbox-groups after the scroll fix: `38 passed`.
- Stack E2E (`infra/local/stack-e2e.sh`): `10 passed (1.7m)`, including "sender name from the mailbox menu": Mailpit's
  From is `{ Name: "Alica Šimić", Address: "alice@dt-mail.test" }` and the raw header is an encoded word.

## Deliberate breaks
1. `@SingleLine` made to always pass → `AssertionError: "A\r\nBcc: x@dt-mail.test": expected 200 to be 400`,
   `Tests 1 failed | 26 skipped (27)`. Restored → passes (in the 41/41 and 455/455 runs above).
2. Seed without the `display_name_seeded_at` guard → `× waits for discovery …`, `× never overwrites a name the user set
   …`, `AssertionError: expected 'seeded' to be 'done'`, `Tests 2 failed | 2 passed (4)`. Restored → passes.

## Design review
Independent reviewer (design-review skill, one round, separate agent, screenshots + TASK-033 dialog as reference):
**PASS in round 1**, no category below 7 (hierarchy 8, typography 9, colour 9, layout 8, components 8, responsive 7,
accessibility 8, brand fit 9). Required changes and what happened:
1. Medium — mobile: the menu of the last mailbox ran past the drawer's bottom → fixed: the drawer scrolls the opened
   panel into view (`scrollIntoView({ block: "nearest" })` after a frame); screenshots re-taken.
2. Medium — mobile: the success toast sits on the composer's toolbar → not changed: toast placement predates this task
   (noted below).
3. Low — the composer keeps the default identity's signature after switching From → predates this task (noted below).
4. Low — the docked composer is flush with the screen bottom on desktop → existing docking, intended.

## NOT RUN
- Real mailbox / prod: never (rules). The seed on the Owner's mailboxes is seen only after the release.

## Docs updated
Spec, ADR-050, `docs/technical/accounts.md`, `database.md`, `sync-engine.md`, `web.md`, this file, screenshots.

## Open questions / risks
- Follow-ups (not in scope): the signature does not follow a changed From; the toast overlaps the composer toolbar on
  phones; per-identity names for aliases.
- After the release the seed runs once for every mailbox without a name: one small query per mailbox, database only.

## Suggested commit message
feat: sender name per mailbox, seeded once from Sent (TASK-037)
