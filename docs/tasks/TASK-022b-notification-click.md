# TASK-022b — Notification click clears the way to the thread
Depends on: TASK-022 (service worker `notificationclick`, `ServiceWorkerSetup`), TASK-018 (composer), TASK-033 (mailbox dialogs)
Read first: docs/00-MANIFEST.md, docs/technical/push.md, `apps/web/app/_components/ServiceWorkerSetup.tsx`

## Goal
Owner test on his iPhone, 2026-11-30: push works and a tap opens the right mail, but Settings had been left open before the
phone was locked and stayed on top of the thread. He had to close it to find the mail.

## Scope
- One generic path for "the app is opened on a page from outside" (`app/_lib/outside-nav.ts`, `openFromOutside(url, navigate)`):
  1. only an app path is accepted (`/…`, not `//` or a full URL), otherwise nothing happens;
  2. `dismissOverlays()`: Settings, the mailbox dialogs, the confirm dialog, the phone drawer and menus close; any other open
     native `<dialog>` closes too (future dialogs behave the same); the menus listen to the `dt:dismiss-overlays` event;
  3. every composer is minimised, never closed or discarded (text and draft stay); an expanded one is no longer expanded;
  4. then the router shows the page; a thread opens full screen on a phone.
- The service worker's `{ type: "open", url }` message uses it (the `openWindow` path loads a fresh page, nothing is open).
  A later deep link calls the same function.
- A phone shows one composer full screen; a minimised one is hidden behind a button "Nadaljuj s pisanjem" (bottom left) that
  brings it back. Page behind a minimised composer is no longer inert.

## Out of scope
Worker changes, push payloads, desktop dock design (a minimised window already docked as a title bar).

## Tests
- Unit (`outside-nav.test.ts`): path check; overlays closed, composer minimised and kept, then navigate; foreign url ignored.
- e2e (`pwa.spec.ts`, desktop and phone projects), the worker's message simulated: Settings open → closed and the thread
  visible (also on a 390 px phone); composer with text → minimised, thread visible, restoring shows the text.

## Acceptance
Tapping a notification with Settings (or any dialog) open shows the thread without closing anything by hand; an unsent
composer is still there afterwards.
