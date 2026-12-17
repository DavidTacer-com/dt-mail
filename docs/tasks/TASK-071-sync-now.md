# TASK-071 — "Preveri novo pošto": check the server now
Depends on: TASK-012-2 (sync runner, ADR-029), TASK-017 (NOTIFY + SSE, ADR-042), TASK-034b ("Osveži" in Unread).
Read first: docs/00-MANIFEST.md, ADR-029, ADR-035, ADR-042, `apps/worker/src/runner/sync-runner.ts`,
`packages/db/src/listener.ts`, `apps/api/src/account/mailboxes.controller.ts`, `apps/web/app/_components/Sidebar.tsx`.

## Goal
Owner: when waiting for a mail he wants to check the server right now. A refresh (circular arrow) button next to the
sidebar footer line "Sinhronizirano pred X min." makes the worker check the mailbox(es) on the IMAP server at once, not
just re-render the client.

## Found (before)
- The list header's "Osveži" (Unread view only, while read rows are kept) only calls `settleUnread` in the client.
- The worker syncs with IDLE on INBOX and a 2-minute poll of all folders; `SyncRunner.wake(id)` exists (IDLE, tests).
- No way for the api to ask the worker to sync: `mail_jobs` are write-back jobs, `dt_changes` goes worker/api → api.

## Scope
### 1. Signal (db)
- `listenChannel(channel, …)` in `@dt-mail/db` (the reconnecting LISTEN connection of ADR-042, any channel);
  `listenChanges` uses it.
- Channel `dt_sync_now`, payload = mailbox ids comma-separated; `requestSyncNow(db, ids)`, `parseSyncNowPayload`.

### 2. API
- `POST /api/v1/mailboxes/sync-now`, body `{ mailboxId? }` (JSON, CSRF as every write) → 202
  `{ requestedAt, mailboxIds, paused, coalesced }`. Only the caller's own mailboxes; another user's, removed or unknown
  `mailboxId` → 404. Paused (`auth_failed`) mailboxes are listed in `paused`, not sent.
- Rate limit per user: at most one notice per 10 s; a request within the window gets the earlier answer with
  `coalesced: true` (also a concurrent double click). `requestedAt` is the database's `now()`.
- OpenAPI regenerated (`pnpm api:generate`), `packages/api-client` updated.

### 3. Worker
- One `listenSyncNow` LISTEN connection per worker process; `SyncRunner.syncNow(ids)` wakes the owned loops (others are
  ignored, their owner hears the same notice). The cycle is the normal one: INBOX first, then the other folders; its
  steps run one at a time under `withMailbox`, so no connection beyond the loop's own; wakes during a cycle coalesce
  into one more cycle.

### 4. Web
- `SyncNowButton` in the sidebar footer (desktop sidebar and phone drawer share it), icon `refresh`, label and tooltip
  "Preveri novo pošto" / "Check for new mail", `aria-busy` and a `role=status` text while it runs. Spins until every
  asked mailbox's `lastSyncedAt` ≥ `requestedAt` (GET /mailboxes every 1 s, at most 30 s, at least 0.6 s of spin).
- Shown whenever the user has mailboxes, also when the footer line is hidden (a mailbox syncing or refusing its
  password: the switcher shows that, as before).
- Failure of the request → toast "Pošte ni bilo mogoče preveriti. Poskusite znova."; no report within 30 s → toast
  "Strežnik se še ni odzval. Nova pošta bo prišla ob naslednjem preverjanju.".
- "Osveži" in the list header also runs the same check (one shared state; a click while one runs adds nothing).

## Decisions already made
No new dependency, **no migration**, ADR-086 (signal and limits). Product decisions in `TASK-071.feedback.md`.

## Tests
- Integration: `packages/db/src/sync-now.int.test.ts`; `apps/worker/src/runner/sync-now.int.test.ts` (Dovecot: new mail
  at once without the poll, coalescing, connection count, only owned); `apps/api/src/account/sync-now.int.test.ts`
  (401, own mailboxes only, paused/removed, window per user, 404, validation).
- Unit: `apps/web/app/_lib/sync-now.test.ts`.
- E2E desktop + mobile: `apps/web/e2e/sync-now.spec.ts`; `unread-sticky.spec.ts` asserts "Osveži" sends the request.

## Acceptance criteria
- A click brings new mail within seconds through the normal change records / SSE path; the footer then says "zdaj".
- Repeated clicks and two tabs cause at most one worker wake per user per 10 s.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm api:check`, `pnpm test:int`, e2e green; `ci-ok` green.
