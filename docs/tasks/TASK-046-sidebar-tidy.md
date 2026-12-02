# TASK-046 — Sidebar tidy-up
Depends on: TASK-014b (shell), TASK-022 (settings dialog), TASK-038 (sidebar scroller)
Read first: docs/00-MANIFEST.md, `apps/web/app/_components/Sidebar.tsx`, `SettingsDialog.tsx`, `Preferences.tsx`, `MailShell.tsx` (Drawer)

## Goal
Owner (2026-12-02): the theme and language switches are a near one-time setting and need not be always visible; "Novo
sporočilo" must always stay visible.

## Scope (web UI only, no API, no migration, no ADR)
1. Theme (system / light / dark) and language (SL / EN) leave the sidebar footer and become the first section of the
   Settings dialog, "Videz in jezik" / "Appearance and language" (`settings.appearance`). Same `Preferences` component,
   same store and persistence (`dt.theme`, locale). The sign-in screen keeps its own switches.
2. The sidebar footer keeps the sync status and the signed-in address with "Odjava".
3. The sidebar's top (logo, settings button, "Novo sporočilo") is fixed; only folders and mailboxes scroll. The phone
   drawer is the same component, so it behaves the same; the floating "Novo" button stays on the page as before.
4. Keyboard and screen-reader behaviour unchanged (radio groups with arrow keys, names, tooltips); sl/en.

## Tests
- E2E `sidebar-tidy.spec.ts` (desktop + phone): a 15-mailbox list scrolled to its end keeps "Novo sporočilo" and
  "Nastavitve" at the same place inside the viewport; footer is compact (no radio group); theme and language changed in
  Settings, by keyboard too, and they persist after reload.
- Updated: `shell.spec.ts`, `quick-actions.spec.ts` (switches now reached through Settings).
- Proof screenshots: `sidebar-tidy-shots.spec.ts` (`SHOTS_DIR=… SHOTS_PREFIX=before|after`), skipped otherwise.

## Must not touch
API, worker, migrations, HANDOFF, the task index.

## Acceptance criteria
- No theme or language switch in the sidebar; both in Settings and working as before.
- With a long mailbox list the top of the sidebar does not move while scrolling, on desktop and in the phone drawer.
- `pnpm lint`, `pnpm typecheck`, the e2e specs above pass.
