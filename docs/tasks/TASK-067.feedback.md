# TASK-067 feedback — Folder management
Status: DONE — part 1 (api + worker) PR #226, part 2 (web) stacked on it; both into `dev`, not merged.

## Models used (part — tier — subagent yes/no)
All parts (design, API, worker, tests, docs) — high — no subagents.

## Found at the start
The brief assumed the web already lists the server's folders in the sidebar and has a "Premakni v" picker. On
origin/dev `e3bcee1` neither exists: "Mape" is only the accessible name of the views list, the web calls `GET /folders`
for counts and the rule form only, there is no folder route (the api has `view=folder`), and moving into a folder is only
reachable through an assistant proposal. Part 2 builds the folder list, the folder view and the picker as the base of the
folder management UI (reported to the coordinator).

The local Dovecot 2.4 answers `ENABLE UTF8=ACCEPT` with OK but still lists folder names in modified UTF-7 and refuses a
UTF-8 name ("Mailbox name is not valid mUTF-7"). imapflow decodes only when UTF-8 is not enabled, so the worker stores
such paths encoded (`Pla&AQ0-ano`) and every non-ASCII folder name showed encoded. Handled in ADR-084 (see 6 below).

## Product decisions (Owner unavailable; Gmail/Outlook-like defaults, ADR-084)
1. **Done on the server at once, by the api** (not the worker's queue): the user sees the server's answer (name taken,
   refused, server unreachable) and the folder exists for every client when the dialog closes. Needs the server to be
   reachable at that moment (Gmail and Outlook web behave the same).
2. **Delete only an empty folder without subfolders.** A folder that holds mail (here or only on the server) or has
   subfolders is refused with a clear message; the web offers "Odpri mapo" so the user moves the mail (e.g. to Arhiv)
   and then deletes. Chosen over "move to Trash, then delete" because that path crosses two clients and two asynchronous
   steps (move write-back, then DELETE) in which a DELETE could run before the server copy left the folder; refusing
   cannot lose mail. Deleting a parent with its subfolders is likewise two steps.
3. **Role folders never change:** Inbox, Sent (main and other clients' Sent, ADR-075), Drafts, Trash, Junk, Archive, a
   role folder DT Mail is still creating, INBOX by name. Subfolders only go into user folders (not into Inbox or Sent),
   as in Gmail; on a server with the `INBOX.` prefix every top-level folder is under INBOX anyway.
4. **Names:** outer spaces trimmed, 1–100 characters (full path ≤ 250), not the server's delimiter (`/` or `.`), no `*`,
   `%` or control characters, not "INBOX" at the top level, unique among the mailbox's folders ignoring case ("Računi" =
   "RAČUNI"). A case-only rename of the same folder is allowed.
5. **Rename keeps everything:** the folder keeps its id, mail, conversations, rules and subfolders (their paths follow);
   subscriptions move to the new names. A renamed folder's rules keep working.
6. **Non-ASCII names on servers that want modified UTF-7:** sent as typed; when the server refuses that, sent once more in
   modified UTF-7 and stored as the server lists it. `GET /folders` shows names decoded, which also fixes how existing
   non-ASCII folders created by other clients are shown.
7. **Rules of a deleted folder:** turned off (not deleted), shown with the existing "folder missing" note until the user
   picks another folder; the delete answer says how many were turned off. The same happens when another client deletes the
   folder (discovery purge after the 10-minute grace period).
8. **New folders are subscribed** (other clients show them); a rename moves the subscriptions.
9. **Per mailbox:** a folder belongs to one mailbox; the dialogs name the mailbox when the user has several.
10. **Where folders show:** a "Moje mape" section below the mailbox switcher (the switcher and its password warnings stay above the fold), with the folders of the mailboxes
    in scope; in All inboxes under each mailbox's address. Only user folders are listed (role folders are the views).
11. **"Premakni v"** is offered in the selection bar and the conversation toolbar everywhere except Osnutki, Smetnjak and
    Vsiljena pošta; it lists the mailbox's own folders (Arhiv, Prejeto, Smetnjak, Vsiljena have their own buttons).
    Conversations of several mailboxes at once are refused with a toast (a folder belongs to one mailbox).
12. **In a folder** the bar offers: back to the Inbox (the row's quick move), Trash, read, star, Spam, "Premakni v".
13. **Drag & drop** onto a sidebar folder: not built (optional in the brief); "Premakni v" covers moving, and drag &
    drop needs its own keyboard-accessible design. Left for a later task.

## What I implemented (part 1)
- Migration `0054_folder_management`: `mailboxes.folders_changed_at`.
- `@dt-mail/core`: `folderNameIssue`, `cleanFolderName`, `folderNameKey`, `FOLDER_NAME_MAX`/`FOLDER_PATH_MAX`;
  `encodeMutf7`/`decodeMutf7`/`looksMutf7` (RFC 3501 §5.1.3, no dependency).
- `@dt-mail/db` `folder-admin.ts`: `disableFolderRules`, `markFoldersChanged`, `foldersChangedSince`.
- API `apps/api/src/folders/`: `FoldersController` (`POST /folders`, `PATCH|DELETE /folders/:id`), `FoldersService`
  (ownership, name rules, IMAP CREATE/RENAME/DELETE + (UN)SUBSCRIBE, rows under the folders lock, adoption of rows a
  discovery inserted meanwhile, audit `folder.*`, `label` change records), `folder-imap.ts` (session, error codes).
  `GET /folders` moved to `account/folders.query.ts` and adds `delimiter`, `manageable`, decoded `name`.
- Worker: `syncFolders` passes `listedAt` (database time before LIST); `saveFolders` drops a stale answer (`stale: true`)
  and turns off rules of purged folders.
- OpenAPI + api-client regenerated; web fixtures carry the two new fields.
- Docs: ADR-084, `technical/api.md` §Folder management, `technical/sync-engine.md` §Folder discovery,
  `technical/database.md` 0054.

## What I implemented (part 2, web)
- `_lib/folders.ts`: `folderTree`, `folderHref`, `folderErrorKey`, `useFolderLists`, `useFolderDialog`, `useMovePicker`,
  `useMoveToFolder` (undo by the server's token), `useDeleteFolder`.
- `FolderDialog.tsx` (create / rename), `MoveDialog.tsx` ("Premakni v" + "Ustvari novo mapo"), `SidebarFolders.tsx`
  ("Moje mape", the folder "⋯" disclosure); `Sidebar.tsx`, `MailShell.tsx` (folder page, dialogs), `ThreadList.tsx`
  (`folderId`, `MoveButton`), `ThreadView.tsx` (toolbar button), `RulesSection.tsx` (names, "Ustvari novo mapo …"),
  `mail/[view]/page.tsx` (`/mail/folder`), `_lib/search.ts` (`folder` in `listHref`), `_lib/thread-actions.ts` (folder
  actions), api client (`createFolder`, `renameFolder`, `deleteFolder`, `folderId` on lists, counts and view actions).
- Fake api / e2e mock: user folders in `ThreadStore` (validation as the api, moves with undo, delete turns rules off).
- i18n: `folders.*`, `move.*`, `view.folder`, `settings.rules.createFolder` (sl, en).
- Docs: `technical/web.md` §Folders.

## Proof (this session, local Docker: Postgres 17, Dovecot 2.4.2, Mailpit)
- `pnpm test:int apps/api/src/folders` → `Tests  11 passed (11)`.
- `pnpm test:int apps/worker/src/folders apps/worker/src/runner/role-folders` → `Tests  21 passed (21)`.
- Full `pnpm test:int` → `Tests  1 failed | 902 passed (903)`: the schema snapshot of `migrate.int.test.ts` lacked
  `folders_changed_at`; added to `schema.ts`'s expected columns, then `migrate.int.test.ts` → `Tests  8 passed (8)`.
- `pnpm test` → `Test Files  108 passed (108)`, `Tests  1328 passed (1328)`; `pnpm lint`, `pnpm typecheck` clean.
- E2E `e2e/folders.spec.ts` (desktop + mobile) → `14 passed`. Full desktop suite → `487 passed`, 2 failed: the mailbox
  state lines (`mailboxes.spec.ts`, `add-mailbox.spec.ts`) were pushed below the fold by "Moje mape", so the section moved
  below the mailbox switcher; then folders, mailboxes, add-mailbox, sidebar-tidy, shell, layout-scroll and rules specs on
  both projects → `96 passed`.
- PR #226 CI: `ci-ok` success (verify, integration 1/2 + 2/2, e2e 1/3–3/3).

### Deliberate breaks
- Worker: stale-LIST guard off (`if (false && options.listedAt …)`) and `disableFolderRules` on purge commented out →
  `× drops a LIST read before the api changed the folders …`, `× a folder deleted in another client turns off the rules …`,
  `Tests  2 failed | 13 passed (15)`; restored → `Tests  15 passed (15)`.
- API: server-side empty check off (`if (false && status.messages > 0)`) and the rename protection removed →
  `× refuses a taken name, a bad name, role folders and INBOX …`, `× refuses a folder with subfolders, with mail here or only
  on the server …`, `Tests  2 failed | 9 passed (11)`; restored → `Tests  11 passed (11)`.

## Open / follow-ups
- Drag & drop onto a sidebar folder (decision 13).
- The assistant's folder list (`assistant.tools.ts`) and the rule summary still show stored paths, which can be modified
  UTF-7 on such servers; only `GET /folders` decodes.
- "Izberi vse v pogledu" in a folder names the view "Mapa", not the folder's name.
