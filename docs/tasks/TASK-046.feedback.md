# TASK-046 feedback
Status: DONE (pending CI `ci-ok` and review)

## Models used
Lead only (no subagents), standard tier.

## What I implemented
- `Sidebar.tsx`: new fixed block `sidebar-top` (logo, settings, "Novo sporočilo"); `sidebar-scroll` now holds only the
  folders and mailboxes; footer = sync status + address + "Odjava"; `Preferences` removed from it.
- `SettingsDialog.tsx`: `AppearanceSection` first in the dialog (anchor `appearance`), rendering `Preferences`.
- i18n: `settings.appearance` (sl "Videz in jezik", en "Appearance and language").
- `docs/technical/web.md` updated.

## Files changed
Sidebar.tsx, SettingsDialog.tsx, sl.json, en.json, e2e: sidebar-tidy.spec.ts (new), sidebar-tidy-shots.spec.ts (new,
skipped without `SHOTS_DIR`), shell.spec.ts, quick-actions.spec.ts; docs.

## Deviations
None. The phone's floating "Novo" button is unchanged (it is inert while the drawer is open; the drawer has its own fixed
"Novo sporočilo").

## New dependencies
None.

## Screenshots (docs/tasks/TASK-046/, synthetic fixture mailboxes only)
Before (list scrolled to its end; the top is gone, switches in the footer): `before-{desktop,phone}-{light,dark}-sidebar-scrolled.png`.
After (top fixed, compact footer): `after-{desktop,phone}-{light,dark}-sidebar-scrolled.png`.
Settings with the new section: `after-{desktop,phone}-{light,dark}-settings.png`.

## Test results (this session)
- `pnpm lint`: clean. `pnpm typecheck`: clean.
- Playwright (desktop + mobile) `sidebar-tidy shell quick-actions settings-layout`: all passed on the final run, except one
  flaky run of the quick-actions tooltip test (Escape closed the tooltip, not the dialog); fixed by waiting for the dialog to
  close, then 2 further runs passed.
- Failures found along the way and fixed: the English dialog is named "Settings" (test relocates it); a page-scroll
  assertion was dropped because the thread list, not the sidebar, makes the document taller at 560 px (pre-existing).

## Deliberate break
NOT RUN — layout change; the e2e asserts `Novo sporočilo` is not inside `sidebar-scroll` and keeps its y after scrolling, which fails by construction on the old structure.

## NOT RUN
Full e2e suite and stack e2e locally (left to CI).

## Suggested commit message
feat(web): theme and language move to Settings; sidebar top stays fixed (TASK-046)
