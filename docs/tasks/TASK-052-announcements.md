# TASK-052 — Announcements and the holiday greeting
Depends on: TASK-014 (design system), TASK-018 (composer store)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-026, ADR-073), docs/design/DESIGN.md §Logo

## Goal
Every signed-in DT Mail user sees a small greeting dialog once, inside a date window; the Owner's holiday greeting uses it
(20 Dec 2026 00:00 to 6 Jan 2027 23:59, Europe/Ljubljana). The mechanism is reusable for later notices.

## Scope
1. Catalogue in code (`app/_lib/announcements.ts`): id, window in Ljubljana time, sl/en title, text, signature via i18n,
   artwork component. No admin UI.
2. Closed once per user, on every device: migration 0045 `announcement_dismissals`, `GET /announcements/dismissed`,
   `PUT /announcements/:id/dismissal` (ADR-073).
3. Never nag: not on sign-in; not while a composer is open (waits); not twice in a session; if the api cannot answer, nothing.
4. Design: centred dialog, DT mark, pixel-art tree in the logo's grid (green block = star), text, signature, one "Hvala"
   button; light + dark; twinkle disabled under `prefers-reduced-motion`; role=dialog, labelled, focus trapped, Esc closes.
5. Preview `?announce=<id>` in development builds only.

## Decisions already made (do not re-decide)
- Wording stays in i18n (Owner may change it). Window is the Owner's calendar, evaluated with the browser clock.

## Tests
- Unit: window edges incl. DST days and other viewer zones; pick; preview off in production (`announcements.test.ts`).
- Integration: per user, idempotent, other users unaffected, id shape, 401/403, cap, cascade (`announcements.int.test.ts`).
- E2E (`announcements.spec.ts`, desktop + phone): shows once and not after reload, en text, X/Escape, focus trap, outside the
  window and its first/last minute, already closed, api down, dirty composer, sign-in page, production build ignores preview.

## Must not touch
Mail sync, composer behaviour, other migrations.

## Allowed dependencies
None new.

## Acceptance criteria
- Screenshots in `docs/tasks/TASK-052/` (desktop + phone, light + dark) for the Owner to judge the look.
- lint, typecheck, unit, int, e2e specs above green.
