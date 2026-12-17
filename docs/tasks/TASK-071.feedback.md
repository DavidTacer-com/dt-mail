# TASK-071 — feedback ("Preveri novo pošto")
Session: stream session for TASK-071, 2026-12-17. Model tier: high (plan, code, review). Branch
`feat/TASK-071-sync-now` from `origin/dev` (f78883a). **No migration.** ADR-086.

## Product decisions taken without the Owner (he authorised the stream to decide)
1. **Transport: Postgres NOTIFY `dt_sync_now`**, not a `mail_jobs` row or a `sync_requested_at` column: no migration,
   immediate (a row read by the 5 s lease tick would be up to 5 s late), same pattern as ADR-042. A notice lost while no
   worker listens only means the 2-min poll does it (the button then says "not answered yet" after 30 s).
2. **The normal cycle, not a special "INBOX only" pass**: INBOX is already first in the incremental pass; the rest of
   the cycle (other folders, bodies, search) runs as on IDLE. The loop's lock keeps it to the loop's own connection.
3. **Rate limit = coalescing, no 429.** One worker wake per user per 10 s; a click inside the window (also a double click,
   two tabs) gets the earlier answer with `coalesced: true`, so the button keeps waiting for the same check instead of
   showing an error. In memory per api process (one on prod), like the SSE cap.
4. **Whole account by default.** The button checks all of the user's mailboxes, whatever scope the list shows (the
   footer line is account-wide too). The endpoint also takes one `mailboxId` for later use (e.g. a per-mailbox menu);
   the web does not use it yet.
5. **Paused mailboxes** (refused password) are not sent; the button finishes as soon as the others reported. Their
   existing error state in the switcher stays as it was; the footer line stays hidden while a mailbox fails (as before),
   but the button is always shown.
6. **"Osveži" in the list header** (Unread view) now settles the list *and* runs the same server check; one shared
   state, so it and the sidebar button never run two checks.
7. **Errors:** request failed → error toast "Pošte ni bilo mogoče preveriti. Poskusite znova."; no report within 30 s →
   error toast "Strežnik se še ni odzval. Nova pošta bo prišla ob naslednjem preverjanju.". A minimum spin of 0.6 s.
8. **Icon**: a new stroke icon `refresh` (circular arrow, clockwise; the mirror of `restore`), 18 px, spins with
   `motion-safe:animate-spin` (no spin for reduced motion; `aria-busy` and a status line say it instead).

## Proof (this session)
Local env: Docker images pulled from mirror.gcr.io (Docker Hub answered 429) and tagged as in `docker-compose.yml`.

`pnpm lint && pnpm typecheck && pnpm test && pnpm api:check`:
```
 Test Files  111 passed (111)
      Tests  1369 passed (1369)
checks exit 0
```
Integration (`vitest.int.config.ts` on packages/db, apps/worker/src/runner, apps/api/src/account, apps/api/src/sync,
openapi):
```
 Test Files  27 passed (27)
      Tests  206 passed (206)
int exit 0
```
E2E (desktop + mobile; sync-now, unread-sticky, sidebar-tidy, small-fixes, mailboxes, icons): `60 passed, 8 skipped`.

### Deliberate breaks
1. Worker: `syncNow` stops waking loops → `sync-now.int.test.ts`:
```
     × a request over dt_sync_now brings new mail in at once, without waiting for the poll 7818ms
     × many requests during a running cycle coalesce into one more cycle, never a connection more at a time 3153ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
      Tests  2 failed | 1 passed (3)
```
2. Api: no window + `mailboxId` not scoped to the caller's user → `sync-now.int.test.ts`:
```
     × a second request within the window sends nothing and returns the earlier answer; after the window a new one goes 47ms
     × one mailbox of the caller: only that one; another user's, a removed or an unknown one: 404 and nothing sent 28ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
      Tests  2 failed | 5 passed (7)
```
3. Web: `syncNowDone` ignores `requestedAt` → `sync-now.test.ts`:
```
     × every asked mailbox synced at or after the request 5ms
     × polls the list until the mailbox reported back 2ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
      Tests  2 failed | 5 passed (7)
```
Restored: ` Test Files  2 passed (2)       Tests  10 passed (10) ` (worker + api), web `Tests 7 passed (7)`.

### Measured
- Worker int test: with IDLE off and a 60 s poll, new mail appended by a second IMAP client is in the cache < 5 s after
  `requestSyncNow`; ten requests during a cycle cost at most two cycles of logins; never two connections open at once.
- Screenshots (desktop footer, phone drawer while spinning) checked in this session; not committed.

## Not done / follow-ups
- No per-mailbox "check now" in the switcher's "⋯" menu (the endpoint supports `mailboxId`).
- Several api processes would each allow one request per user per 10 s (shared counter if that ever happens).

## CI round 1
First CI run of PR #234: e2e shards 2/3 and 3/3 failed in specs that read the toast with `page.getByRole("status")`
(snooze, open-next, quick-actions): "strict mode violation: getByRole('status') resolved to 2 elements". Cause: the
button's always-present screen-reader line had `role="status"`. Fixed: it is a plain `aria-live="polite"` region
(`data-sync-now-status`); the toast stays the page's one status. Local rerun of sync-now, snooze, open-next and
quick-actions (desktop + mobile): `46 passed`.
