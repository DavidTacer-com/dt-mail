# TASK-038 feedback
Status: DONE (pending CI)

## Models used (part — tier — subagent yes/no)
- Spec, code, tests, docs — mid — no.
- Design review of items 1 and 3 — read of the before/after screenshots by the author only; no separate reviewer agent
  (see Deviations).

## What I implemented
1. Sidebar: scroller for navigation and mailboxes, pinned footer (also the phone drawer).
2. Signature follows "Od" while the block is unedited (by value, through the editor; see the spec for why).
3. Toast above the full-screen composer's bottom bar and the safe area on phones (`--dt-toast-bottom`).
4. Live drafts: `draft` change entity (migration 0032, ADR-053); api and worker record ids only; LiveSync refreshes
   Osnutki and its count. Included: it was smaller than feared.

## Files changed (path — why)
- `apps/web/app/_components/{Sidebar,Toaster,Composer,RichEditor}.tsx` — items 1–3.
- `apps/web/app/_lib/live-sync{,.test}.ts` — `draft` invalidation.
- `apps/api/src/drafts/drafts.service.ts`, `apps/api/src/sync/sync.dto.ts`, `apps/worker/src/jobs/send.ts` — changes.
- `packages/db/src/{schema.ts,migrations/0032_draft_changes.ts,migrations/index.ts}`, `packages/api-client/*` (regenerated).
- Tests: `apps/web/e2e/{small-fixes.spec.ts,mock-api.ts}`, `apps/api/src/drafts/drafts.int.test.ts`,
  `apps/worker/src/jobs/send.int.test.ts`.
- Docs: spec, this file, ADR-053, `docs/technical/{api,database,web}.md`, screenshots in `docs/tasks/TASK-038/`.

## Real outputs
- `pnpm test:int apps/api/src/drafts apps/worker/src/jobs/send.int`: 3 files, 27 tests passed.
- `pnpm test`: 61 files, 733 tests passed. `pnpm lint`, `pnpm typecheck`: clean.
- `playwright test e2e/small-fixes.spec.ts`: 9 passed (1 skipped: the phone-only toast test on desktop).
- Before the fix the same spec failed: sidebar footer not in view / no `sidebar-scroll`, toast overlapping the dock.

## Deviations and notes
- Migration number 0032 leaves 0031 free for stream A5. If A5 merges after this PR, Kysely's migrator must accept an
  older-named migration after a newer one; check `allowUnorderedMigrations` or merge A5 first.
- Screenshots are light theme only (the change is layout, not colour).
- The quick design review was done by reading the before/after screenshots: at 600 px the list keeps ~460 px of
  height and the footer ~140 px; on the phone the toast sits 12 px above the formatting row.
