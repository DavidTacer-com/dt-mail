# TASK-016e — Re-sanitise stored bodies with the current rules
Depends on: TASK-016d (ADR-039), TASK-011b (ADR-038)
Read first: ADR-011, ADR-025, ADR-038, ADR-039, docs/technical/sync-engine.md §Bodies and §Snippet rebuild,
`apps/worker/src/bodies/{sync,store,snippets}.ts`

## Why (coordinator, 2026-11-29)
TASK-016d fixed the sanitiser, but bodies stored before keep the old output (no font stack, no border details, hidden
preheaders as zero-width boxes). The Owner judges the fix on mail he already has, so stored bodies must be brought up to
date. Only sanitised HTML is stored (ADR-025), so the HTML has to be fetched again.

## Scope
1. `BODY_VERSION` (sanitiser rules version) in `@dt-mail/mail-html`; `messages.body_version` (migration 0023, default
   0); `storeBody` writes the current version.
2. Worker `resanitizeBodies`: small, throttled, resumable batches inside the sync cycle; re-fetch over IMAP, re-sanitise,
   replace the stored body and snippet, change records for changed rows. Database-only settling of rows that need no
   IMAP. Gone messages keep their body. Attachments untouched.
3. ADR-040 with batch size and rate, gone messages, attachments, snippet version.
4. Never log body text.

## Must not touch
`apps/web`, `apps/api`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
Integration (`apps/worker/src/bodies/resanitize.int.test.ts`, IMAP container): fetch stores the current version and
leaves nothing to do (no connection); old rows: HTML re-fetched with current rules (font stack, corner radius,
preheader as `display:none`, snippet and thread snippet), text-only and gone rows keep theirs, attachments unchanged,
change records only for changed rows, resumable batches of one, no mail text in logs; settling without IMAP (no
location, attempts used up); a newer store wins; only its own mailbox.

## Acceptance criteria
`pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
