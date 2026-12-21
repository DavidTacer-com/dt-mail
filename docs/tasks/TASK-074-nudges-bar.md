# TASK-074 — Reply reminders in one collapsed bar (urgent UX bug)
Depends on: TASK-064 (ADR-082), TASK-069 (collapse pattern).
Read first: docs/00-MANIFEST.md, ADR-082, ADR-088, `apps/web/app/_lib/nudges.ts`, `apps/web/app/_components/Nudges.tsx`.

## Goal
`withNudges` put every reply reminder on top of the Inbox. After ~10 outreach mails in a day, three days later ten tall
reminder rows filled the first screen and all new mail was below the fold ("sync is broken"). New mail must always be
visible at the top.

## Scope
- Web only: `withNudges(items, nudges, expanded)`; `NudgesBar` (first row of the Inbox list, "Čaka na odgovor (N)" /
  "Awaiting reply (N)", collapsed by default, expands to the reminder rows, "Opusti vse" when expanded);
  `_lib/nudges-bar.ts` (zustand + localStorage `dt.nudgesExpanded.<userId>`); i18n sl + en.
- A conversation with a reply is closed by the api at read time (ADR-082) and is then a normal row; no extra web rule.
- `GET /nudges`, the worker, settings and ADR-082 semantics unchanged. No migration. New ADR-088.

## Tests
- Unit: `_lib/nudges.test.ts` (collapsed/expanded composition, ten reminders, no reminders), `_lib/nudges-bar.test.ts`.
- E2E desktop + mobile: `e2e/nudges-bar.spec.ts` (10 reminders + newer mail: bar collapsed, newest row first and fully in
  the viewport, expand, reload keeps it, Opusti vse); `e2e/nudges.spec.ts` adapted (expand the bar first).

## Acceptance criteria
- With 10 reminders the first list row is the newest incoming mail, visible without scrolling, on desktop and phone.
- The bar toggles by mouse and keyboard, the choice is remembered; Opusti vse closes all reminders.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, e2e green; `ci-ok` green.
