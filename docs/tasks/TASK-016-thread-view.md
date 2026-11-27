# TASK-016 — Thread view
Depends on: TASK-015, TASK-031-1 (`GET /threads/:id`, `GET /messages/:id/body`), TASK-030c (image proxy, attachment content)
Read first: docs/technical/api.md §Threads and messages, §Image proxy and attachment content; docs/technical/web.md;
ADR-025, ADR-028

## Goal
The user opens a conversation and reads it: every message with sender, recipients and date, HTML mail shown safely,
remote images blocked until asked, attachments listed; actions work from the open conversation.

## Scope
### 1. Opening
- Rows link to `?thread=<id>` (keeps `?mailbox=`); ≥ 1280 px the reading pane shows it next to the list, below that it
  replaces the list with a "Nazaj na seznam" button. Opening an unread conversation marks it read silently.
### 2. Messages
- `GET /threads/:id`; the latest and unread messages open, older read ones collapsed to one line (click opens).
- Card: initials, sender (+ address), recipients, date; body from `GET /messages/:id/body`: HTML in `MailFrame`, text
  in our reading type; pending bodies polled every 4 s; failed and truncated states.
### 3. Safety (ADR-028)
- `srcdoc` iframe, `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`, CSP meta
  (`default-src 'none'; img-src <origin> data:; font-src <origin>; style-src 'unsafe-inline'; form-action 'none';
  base-uri 'none'` …), `<base target="_blank">`, no referrer. Images: blocked notice + "Prikaži slike" → `images=shown`
  (signed same-origin proxy URLs).
### 4. Attachments
- Chips with name and size; download via the signed `downloadUrl`, image thumbnail and "Predogled" via `previewUrl`
  (TASK-031-3); disabled state when the server returns no URL.
### 5. Toolbar
- Move out of the view, delete, mark unread, star/unstar; moves and "mark unread" close the conversation.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: `mailSrcdoc` CSP and document shape.
- E2E: open + silent mark-read, images blocked → shown through the proxy, collapsed messages, archive from the view,
  attachments, phone layout with Back, unknown thread; security: hostile HTML (script, onerror, tracker image, CSS
  `url()`, form, iframe, meta refresh, link) cannot run, phone home, submit or navigate (`mail-security.spec.ts`).

## Acceptance criteria
- Security tests pass; deliberate breaks (no CSP, `allow-scripts`) fail them.
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
