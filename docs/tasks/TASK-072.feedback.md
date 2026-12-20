# TASK-072 feedback — drag conversations onto a folder
Status: IN REVIEW — PR into `dev`, not merged. The Owner was unavailable and authorized the stream to decide; decisions below.

## Models used (part — tier — subagent yes/no)
All parts (investigation, web, tests, docs) — one lead session — no subagents.

## Product decisions (taken without the Owner)
1. **Role folders are targets where the bulk bar offers the action** (`actionsFor`): Prejeto = move to inbox, untrash or "not
   spam" by the source view; Arhiv = archive; Koš = trash; Neželeno = spam. So a list never drops onto its own folder, Koš
   accepts nothing from Koš, and from Koš/Neželeno only the moves the bulk bar has. Drafts, Sent, Starred, Snoozed, Unread
   are views, not folders, and are not targets.
2. **User folders only from lists that offer "Premakni v"** (not Drafts, Koš, Neželeno). A drag from Koš or Neželeno can only
   reach Prejeto (and Koš from Neželeno).
3. **Unified inbox / several mailboxes.** A user folder belongs to one mailbox, so it accepts a drag only when every dragged
   conversation is of that mailbox; a mixed selection fits no user folder (all show not-allowed) — the same rule as
   "Premakni v", which answers with a toast; a drag has no moment to show one, the dimmed targets are the answer. Role
   folders take any mix (thread actions work per conversation).
4. **A drag takes the selection only when the row is part of it.** "Select all in view" (banner) covers rows that are not
   loaded, so a drag then moves just the dragged row.
5. **Touch is never draggable** (pointer media query), so swipe and long press keep their meaning; keyboard users keep
   "Premakni v".
6. **Collapsed »Moje mape« opens during a drag** (600 ms on the heading) and closes again when the drag ends; the stored
   choice (TASK-069) is not changed.
7. **Preview text is only the count** ("3 pogovori"); no subject or address ever reaches the drag data or the DOM preview.
8. **Sidebar scroll:** the sidebar scrolls on its own; a target scrolled out of sight is reached by scrolling it first (the
   browser also autoscrolls near the edge). No custom autoscroll.

## Findings while building
- Chromium sends `relatedTarget: null` on `dragenter`/`dragleave`, so "did the pointer leave the target?" cannot use
  `contains(relatedTarget)`: targets count enters minus leaves (the first e2e run showed the refusing target never marked).
- A target must `preventDefault` on `dragenter` and `dragover` to stay the current target; a refusing one sets
  `dropEffect = "none"` (not-allowed cursor, no `drop`).
- The source row leaves the list with the move and may never receive `dragend`, so the drop handler ends the drag itself.
- **CI date bomb (fixed here, outside the feature):** the TASK-052 holiday greeting opens on the real clock from 2026-12-20
  (the day of this task), and its modal dialog covered the page in e2e specs that do not pin the clock, so `open-next`,
  `folders`, `list-keys` … timed out and the e2e shards hit their job timeout (first CI run of this PR: `ci-ok` failure, three
  shards cancelled; `dev` would fail the same for any PR today). Fix, test harness only: `e2e/mock-api.ts` closes
  `holiday-2026` by default (`dismissed` default), and the specs that test the greeting (`announcements.spec.ts`,
  `announcements-shots.spec.ts`) pass `dismissed: []`. `announcements.spec.ts` 24 passed after the change.

## Proof
Real output from this session (2026-12-20):
- `pnpm exec vitest run packages/i18n apps/web/app` → `Tests 505 passed (505)` (includes the 10 new `drag-move.test.ts`).
- `pnpm --filter @dt-mail/web typecheck` and `pnpm lint` (eslint . --max-warnings=0): no output, exit 0.
- `pnpm build` (web, standalone) green; `playwright test e2e/drag-to-folder.spec.ts --project=desktop` → `6 passed, 1 skipped`
  (the skip is the phone-only check; it runs in the mobile project).
- Neighbours, desktop + mobile: `folders`, `folders-collapse`, `range-select`, `list-keys`, `quick-actions`, `drag-to-folder` →
  `69 passed (1.2m), 47 skipped` (project-specific skips), run with the holiday greeting dismissed in the mock (first as a local
  edit, then committed as the harness fix above).
- **Deliberate break:** `dropState` no longer refusing the folder being shown (`&& true`) →
  `FAIL drag-move.test.ts > dropState > refuses the folder being shown: expected 'ok' to be 'no'`, `1 failed | 9 passed`;
  restored → `10 passed`.
- Before the fix, the e2e showed the refusing target never marked (Chromium `relatedTarget: null`), see Findings.

Not run: `pnpm test:int` (no api, worker or database change; CI's integration jobs ran green on this PR).
