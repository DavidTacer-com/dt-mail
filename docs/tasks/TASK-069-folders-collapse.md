# TASK-069 — "Moje mape": collapsible, and INBOX.-prefixed folders
Depends on: TASK-067 (folder management), TASK-013c / ADR-044 (role folders created on first use), TASK-056 / ADR-075.
Read first: docs/00-MANIFEST.md, ADR-044, ADR-084, `apps/web/app/_components/SidebarFolders.tsx`,
`apps/worker/src/folders/discover.ts`, `apps/worker/src/jobs/role-folders.ts`, `apps/worker/src/jobs/drafts.ts`.

## Goal
1. Owner: the "Moje mape" section of the sidebar must be collapsible.
2. Owner's screenshot of one mailbox's "Moje mape": "INBOX.Drafts", "INBOX.Junk", "INBOX.Trash", "Izbrisano" (5),
   "Neželena e-pošta". Find why the `INBOX.` names show and whether they are the mailbox's role folders or duplicates of
   role folders DT Mail created at the root; fix what is a bug.

## Scope
### 1. Collapse (web)
- The heading is a disclosure button: chevron, `aria-expanded`, `aria-controls`, Enter/Space. Expanded by default.
- Collapsed: folder list and "Nova mapa" hidden; the folder being shown stays listed; the heading shows the unread sum of
  the hidden folders.
- Remembered per user on this device (localStorage, try/catch). Desktop sidebar and phone drawer share it.

### 2. INBOX. prefix (worker, api)
- Role detection by name: after the top level of the personal namespace, also a folder directly under INBOX and a flat
  top-level `INBOX.<name>` (server delimiter not `.`), ranked after the top level; never deeper; only imapflow's name table.
- `findDraftsFolder`: a flat `INBOX.Drafts` is the Drafts folder (no second Drafts created at the root).
- `GET /folders`: a flat top-level `INBOX.<name>` is shown as `<name>`; a real child of INBOX already shows its leaf name.
- Nothing is moved, renamed or deleted on any server automatically.

## Decisions already made
No new dependency, no migration, no ADR (refinement of ADR-044 detection rules; product decisions in
`TASK-069.feedback.md`).

## Tests
- Unit: `apps/worker/src/folders/discover.test.ts`, `apps/worker/src/jobs/drafts.test.ts`,
  `packages/core/src/folder-name.test.ts`, `apps/web/app/_lib/folders-section.test.ts`.
- Integration (Dovecot): `apps/worker/src/runner/role-folders.int.test.ts` (flat `INBOX.Trash`/`INBOX.Junk`/`INBOX.Drafts`).
- E2E desktop + mobile: `apps/web/e2e/folders-collapse.spec.ts`.

## Acceptance criteria
- "Moje mape" collapses and expands by mouse and keyboard, remembers the choice, keeps the current folder visible.
- On a mailbox whose role folders are flat `INBOX.Trash`/`INBOX.Junk`/`INBOX.Drafts`, Delete and Spam file into them and no
  root Trash/Junk is created; they are views, not "Moje mape" entries.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, e2e green; `ci-ok` green.
