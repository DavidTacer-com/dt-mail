# TASK-067 — Folder management
Depends on: TASK-008 (folder discovery), TASK-013-2 (moves), TASK-060 (rules), TASK-030a/c (api IMAP session)
Read first: docs/00-MANIFEST.md, ADR-044, ADR-075, ADR-079, ADR-084, `apps/worker/src/folders/*`, `apps/api/src/media/imap-part.ts`

## Goal
A user creates (also as a subfolder of a user folder), renames and deletes their own folders, per mailbox, on the IMAP
server so every client sees the change. Entry points: the sidebar (folders under each mailbox, "Nova mapa", a ⋮ menu per
user folder), "Ustvari novo mapo" in the "Premakni v" picker (then moves into it) and in the rule form's folder select
(then selects it). Role folders (Inbox, Sent — other clients' Sent too —, Drafts, Trash, Junk, Archive) never change.

## Scope
Found at the start (origin/dev e3bcee1): the web had no folder list, no folder view and no "Premakni v" picker (only the
assistant moved threads into a folder; the api already had `view=folder`). The web part therefore builds those too.
- **Part 1 (api + worker):** migration 0054 (`mailboxes.folders_changed_at`); `POST /folders`, `PATCH /folders/:id`,
  `DELETE /folders/:id`; `GET /folders` adds `delimiter`, `manageable`, decoded `name`; folder discovery drops LIST answers
  older than an api change and turns off rules of purged folders; `@dt-mail/core` `folderNameIssue` and modified UTF-7;
  OpenAPI + api-client.
- **Part 2 (web):** user folders under each mailbox in the sidebar (tree by `parentPath`), a folder view
  (`/mail/folder?folder=`), "Premakni v" in the list toolbar and the conversation with "Ustvari novo mapo", "Nova mapa"
  and the folder ⋮ menu (Nova podmapa, Preimenuj, Izbriši with confirmation), the rule form's "Ustvari novo mapo", the
  rule list's note on a rule turned off by a deleted folder; sl/en strings; fake api and e2e mock.

## Decisions already made
ADR-084. No new runtime dependency. Expand-only migration. Product decisions without the Owner: `TASK-067.feedback.md`.

## Tests
- Integration (Dovecot): `apps/api/src/folders/folders.int.test.ts` (create, subfolder, non-ASCII, rename with subfolders,
  mail and rules, delete, every refusal, role folders, another user, paused mailbox); `apps/worker/src/folders/sync.int.test.ts`
  (stale LIST dropped, purge turns rules off).
- Unit: `packages/core/src/folder-name.test.ts`, `packages/core/src/mutf7.test.ts`; web `_lib/folders.test.ts`.
- E2E (desktop + mobile): `e2e/folders.spec.ts`.

## Acceptance criteria
- Create / subfolder / rename / delete work against Dovecot and show at once; the refusals have clear messages.
- Delete never loses mail (only empty folders); role folders cannot be renamed or deleted (api refuses, web offers nothing).
- A rule whose folder is deleted is off and says so; a renamed folder keeps its rules.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, e2e green; `ci-ok` green.
