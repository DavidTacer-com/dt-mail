# TASK-067 feedback — Folder management
Status: IN PROGRESS — part 1 (api + worker) in a PR into `dev`, not merged; part 2 (web) follows in its own PR.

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
