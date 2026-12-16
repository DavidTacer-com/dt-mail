# TASK-069 feedback — "Moje mape": collapsible, and INBOX.-prefixed folders
Status: DONE — PR into `dev`, not merged.

## Models used (part — tier — subagent yes/no)
All parts (investigation, worker, api, web, tests, docs) — high — no subagents.

## Pipeline
See the PR's `ci-ok` run.

## Investigation: what the screenshot shows (part 2)
The Owner's mailbox was **not** inspected (no real mailbox, no prod data; DEVELOPMENT-RULES §17). Findings come from the
code, imapflow 2.12.2's LIST handling and the local Dovecot.

1. **Where an `INBOX.` name comes from.** imapflow builds `name` as the last segment of the path split by the delimiter the
   server lists (`commands/list.js`). On a server whose delimiter is `.` (`INBOX.Drafts` a real child of INBOX), `name` is
   already `Drafts`, and the web already shows children of the non-listed INBOX at the top of "Moje mape" (`folderTree`).
   So a row reading "INBOX.Drafts" means the **name itself** is `INBOX.Drafts`: a top-level folder on a server whose
   delimiter is `/` (or NIL). Typical origin: an `INBOX.`-prefixed tree (Courier/cPanel-style) copied onto a `/` server
   by a migration, or a client configured with an `INBOX.` path prefix. "Izbrisano" and "Neželena e-pošta" showing by
   their own names fits the same picture (plain top-level folders).
2. **Were they the role folders?** Role detection did not see them: imapflow's name table does not know "INBOX.Drafts" as
   a name, and DT Mail only accepted name matches at the top level of the personal namespace. So on such a mailbox
   **without SPECIAL-USE** DT Mail had no Trash/Junk/Drafts and, on first use (ADR-044 / TASK-013c and `findDraftsFolder`),
   **created a second `Trash`, `Junk` and `Drafts` at the root** — the flat `INBOX.*` copies then stayed in "Moje mape" as
   user folders. Reproduced against the local Dovecot (deliberate break below: the server ends with 7 folders, root
   `Trash` and `Junk` added next to `INBOX.Trash`/`INBOX.Junk`). If the server has SPECIAL-USE on its own root
   `Drafts`/`Trash`/`Junk`, those are the real role folders and the `INBOX.*` ones are leftovers of another client or a
   migration; DT Mail cannot tell which case the Owner's mailbox is without looking at it, and both now behave correctly.
3. **Same gap with a real hierarchy:** a server with delimiter `.` whose NAMESPACE reports no prefix (or that has no
   NAMESPACE: imapflow then derives an empty prefix from `LIST "" ""`) keeps `INBOX.Trash` as a child of INBOX; the name
   match was dropped (parent `INBOX` ≠ top level ``), and DT Mail likewise created a root Trash. Sent already accepted
   both forms since TASK-056; the other roles did not.
4. **Localized names** ("Izbrisano", "Neželena e-pošta"): not in imapflow's table, so they stay user folders unless the
   server marks them with SPECIAL-USE. Not guessed (as instructed).
5. Folder creation paths checked: `role-folders.ts` `serverPath` (adds the namespace prefix; correct), the api's
   `POST /folders` (creates under the personal prefix; correct), `ensureRoleFolder` (looks for an exact path equal to its
   name, so it relies on discovery having given the role — fixed through 2), `findDraftsFolder` (name `drafts` at any
   level; a flat `INBOX.Drafts` was missed — fixed).

## Product decisions (Owner unavailable)
1. **Collapse default and memory:** expanded by default; the collapsed state is per user on this device (localStorage
   `dt.foldersCollapsed.<userId>`, try/catch — private mode only forgets it), shared by the desktop sidebar and the phone
   drawer, like the mailbox domain groups (TASK-033-3).
2. **Collapsed with a folder open:** that folder's row stays visible under the heading (with its ⋯ menu and
   `aria-current`), so the user still sees where they are; every other folder and "Nova mapa" are hidden. Chosen over a
   text hint because the row is also the way back after scrolling the list.
3. **Collapsed unread:** the heading shows the unread sum of the folders it hides (screen readers hear "N neprebranih"),
   as a collapsed mailbox group does.
4. **Role ranking:** a server SPECIAL-USE attribute, then an exact name at the top level of the personal namespace, then a
   name directly under INBOX or a flat `INBOX.<name>`. So on a mailbox that already has a root `Trash` (the server's, or
   one DT Mail created before this fix) nothing changes: the root keeps the role, the `INBOX.*` copy stays a user folder.
   Roles never move between existing folders because of this change unless the mailbox had no folder for that role.
5. **Display:** a flat top-level `INBOX.<name>` is shown as `<name>` (`GET /folders`, `folderDisplayName`), as the same
   folder would be on a `.` server; `path` stays as listed, so moves, rules and rename keep working. Renaming such a folder
   puts the new name at the top level of the personal namespace (the api's usual rule).
6. **No automatic clean-up:** duplicates DT Mail may already have created on a mailbox are left as they are; nothing is
   moved or deleted on any server. If the Owner wants one set, the user folders can be emptied with "Premakni v" and then
   deleted (TASK-067); the role folders cannot be deleted from DT Mail.

## What I implemented
- Worker `folders/discover.ts`: `roleByName` (top level, then INBOX child or flat `INBOX.` name by imapflow's
  `special-use` table), ranking in `sourceRank`. `jobs/drafts.ts` `findDraftsFolder`: flat `INBOX.Drafts` after `Drafts`.
- `@dt-mail/core` `folderDisplayName`; api `account/folders.query.ts` uses it for `name`.
- Web: `_lib/folders-section.ts` (store + storage), `SidebarFolders.tsx` (disclosure heading, current row while collapsed,
  unread sum).
- Docs: `technical/sync-engine.md` (role rules), `technical/web.md` (§Folders), `technical/api.md` (`GET /folders`).
- No i18n change (the heading reuses `folders.heading`, the count reuses `list.unread`). No migration, no dependency.

## Files changed (path — why)
- `apps/worker/src/folders/discover.ts`, `discover.test.ts` — role detection for INBOX children and flat `INBOX.` names.
- `apps/worker/src/jobs/drafts.ts`, `drafts.test.ts` — no second Drafts next to a flat `INBOX.Drafts`.
- `apps/worker/src/runner/role-folders.int.test.ts` — Dovecot test with flat `INBOX.*` role folders.
- `packages/core/src/folder-name.ts`, `folder-name.test.ts`, `index.ts` — `folderDisplayName`.
- `apps/api/src/account/folders.query.ts` — display name.
- `apps/web/app/_lib/folders-section.ts`, `folders-section.test.ts` — collapsed state.
- `apps/web/app/_components/SidebarFolders.tsx` — disclosure.
- `apps/web/e2e/folders-collapse.spec.ts` — desktop + mobile.
- Docs above; this file and the task spec.

## Deviations from the task (and why)
- The local Dovecot's namespace was not changed to `INBOX.` + `.` (it would change every user's storage layout and every
  existing integration test). The integration fixture is the flat `INBOX.*` case on the existing `/` namespace (the case
  the screenshot shows); the `.`-delimiter cases are unit-tested with imapflow-shaped LIST entries.

## New dependencies
None (imapflow's own `imapflow/lib/special-use.js` export is used, already a dependency).

## How to verify
- `pnpm test:int apps/worker/src/runner/role-folders` → 7 passed.
- `pnpm --filter @dt-mail/web build && cd apps/web && npx playwright test e2e/folders-collapse.spec.ts` → 2 passed.

## Test results (this session, local Docker: Postgres, Dovecot 2.4, Mailpit)
- `pnpm lint && pnpm typecheck` → clean.
- `pnpm test` → `Test Files  110 passed (110)`, `Tests  1362 passed (1362)`.
- `pnpm test:int apps/worker/src/folders apps/worker/src/runner apps/worker/src/jobs/drafts apps/api/src/folders
  apps/api/src/account` → `Test Files  12 passed (12)`, `Tests  124 passed (124)`.
- E2E `folders-collapse.spec.ts` (desktop + mobile) → `2 passed`; folders, mailboxes, add-mailbox, sidebar-tidy, shell,
  layout-scroll, rules specs on both projects → `96 passed` (28 skipped by their own project filters).

## Deliberate breaks
- Flat `INBOX.` role match off (`if (false && … FLAT_INBOX …)` in `roleByName`) → `× flat INBOX.Trash / INBOX.Junk /
  INBOX.Drafts …` (`expected [ [ 'INBOX', 'inbox' ], …(4) ] to deeply equal …`); with the role assertion skipped as well,
  the server check fails: `expected [ 'INBOX', 'INBOX.Drafts', …(5) ] to deeply equal [ 'INBOX', 'INBOX.Drafts', …(3) ]`
  — the duplicate root Trash and Junk. Restored → `Tests  7 passed (7)`.
- Current folder row while collapsed off (`collapsed && shown && Date.now() < 0`) → both e2e projects `toHaveText` failed
  (`2 failed`); restored → `2 passed`.

## NOT RUN
- Against the Owner's mailbox or `mail.datavallis.com` — never (rules). Which of the cases in "Investigation" 1–3 applies
  to the screenshot's mailbox is for the Owner to confirm (e.g. whether another client shows `INBOX.Drafts` as a
  separate folder next to `Drafts`).
- Full `pnpm test:int` and full e2e suite locally — CI runs them.

## Open questions / risks
- If the Owner's mailbox already has root `Drafts`/`Trash`/`Junk` created by DT Mail next to `INBOX.*`, both sets stay
  (decision 6); the `INBOX.*` ones now show as "Drafts", "Junk", "Trash" in "Moje mape". The Owner may want them merged by
  hand.
- On a `/` server a user folder literally named `INBOX.Trash` in a mailbox without any Trash now becomes the Trash.
- The assistant's folder list still shows stored names (TASK-067 open item), so it may say "INBOX.Drafts".

## Suggested commit message
`fix(web,worker,api): collapsible Moje mape; INBOX.-prefixed role folders found, no duplicate root folders (TASK-069)`
