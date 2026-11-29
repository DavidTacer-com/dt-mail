# TASK-017 — Realtime updates
Depends on: TASK-004b-2 (`changes`, `GET /sync`), TASK-012-2 (sync runner, IDLE), TASK-031-2 (change records from
sync), TASK-013 (write-back), TASK-015/016 (thread list and view)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-013, ADR-029, ADR-031, ADR-042), docs/02-ARCHITECTURE.md §9–10,
docs/technical/api.md §Sync, docs/technical/sync-engine.md, docs/technical/web.md §Data layer, docs/SERVER.md §B.1

## Goal
New mail, flag changes and moves, made by the worker (IMAP IDLE / sync) or by another tab or device, appear in an open
tab within about 2 s, without a reload. Owner chose it as the next priority on 2026-11-29.

## Scope
### 1. Signal (`@dt-mail/db`)
- `recordChange` and `recordChanges` send `pg_notify('dt_changes', '<tenant>:<user>:<seq>')` in the writer's
  transaction: one per user and transaction, with that user's highest seq. Delivered by Postgres only after commit, in
  commit order; nothing for a rollback. No mail content, subject or address, ever.
- `listenChanges({ onNotice, onState })`: one dedicated connection (libpq variables, as `createDb`) that LISTENs and
  reconnects with backoff (1 s doubling to 30 s), reporting `down` / `up`. `parseChangeNotice` accepts only
  `<uuid>:<uuid>:<digits>`.
- No migration, no new table, no Redis client (ADR-042 says why NOTIFY instead of the brief's Redis pub/sub).

### 2. Stream (`apps/api`, `GET /api/v1/sync/events`)
- Server-sent events, not WebSocket (ADR-042: one-way, plain GET through the unchanged Caddy block, no new dependency).
- `RealtimeHub`: per api process one listener (started with the first stream), in-memory fan-out keyed by tenant +
  user; `resync` to all open streams after every listener (re)connect.
- Auth: the global `AuthGuard` (cookie or bearer). Same-origin: `Sec-Fetch-Site: cross-site`, `Origin: null` or an
  `Origin` of another host → 403 `forbidden`. At most 8 streams per user per process → 429 `rate_limited`.
- Response: `text/event-stream; charset=utf-8`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`;
  `retry: 3000`; `event: ready` `{cursor}` (the user's head, a `GET /sync` cursor); `event: changes` `{seq}`;
  `event: resync` `{}`; `: ping` every 25 s. Events that arrive before `ready` are folded into one `resync` after it.
- Every 60 s the session is checked (revoked/expired session, revoked device, inactive user → end) without touching
  `last_seen_at`/`expires_at`. Cut at 64 KB buffered. All streams end on api shutdown.
- In the OpenAPI document (description of the event format); the client is regenerated.

### 3. Web client
- `MailApi.sync(cursor)` and `MailApi.liveEvents()` (live: `EventSource` on `/api/v1/sync/events`; fake: none).
- `LiveSync` (`_lib/live-sync.ts`, no React): first `ready` → cursor + one refetch of the mail queries; `changes` /
  `resync` → replay `GET /sync` from the cursor (pages through `hasMore`, coalesces, > 20 pages → refetch all);
  `invalidationKeys` by entity (thread/message/label → `threads`, `views`, `folders`, `thread`; mailbox → `mailboxes`,
  `identities`, `views`, `folders`). Down: poll the replay every 30 s (no cursor yet: refetch every 30 s); after an HTTP
  error reconnect with 2 s doubling to 60 s; on reconnect replay from the old cursor; a 401 stops it.
- `useLiveSync()` in `MailShell`, once `/me` answered, per user; invalidations wait while a mutation runs.

### 4. Caddy
- No change: the prod block (`docs/SERVER.md` §B.1) passes the stream as it is (tested locally with `caddy:2.10-alpine`
  and that exact block). SERVER.md records it; the agent does not touch the server.

## Decisions already made (do not re-decide)
- Change records are the source; the stream only says "there is something new" (ADR-013 sync contract).
- No mail content in notices; per-user fan-out only; a cap per user; no new secret.
- Fallback is polling plus a replay on reconnect.

## Tests
- Integration (`packages/db`): notice after commit only, none on rollback, one per user with the highest seq in a bulk
  of 2500+ rows, reconnect after `pg_terminate_backend` (down → up), payload parser boundaries.
- Integration (`apps/api`): a change reaches only its user's streams (two streams of one user, another user, another
  tenant, a forged tenant + user); replay from the `ready` cursor returns exactly the later changes; heartbeat; 401;
  403 for cross-site `Origin`, `Origin: null`, an invalid `Origin`, `Sec-Fetch-Site: cross-site`, while same-origin
  and no headers pass; cap 3 in the test (3 → 200, 4th → 429, a closed one frees a slot, another user unaffected);
  default cap 8; a revoked session ends the stream, a valid one keeps it; a listener reconnect sends `resync` and
  later notices still arrive.
- Unit (`apps/web`): `invalidationKeys`; `LiveSync` first ready, replay, paging, coalescing, overflow, down/poll/backoff,
  reconnect replay from the old cursor, browser-side reconnect left alone, 401 stop, other errors kept, stop, no stream.
- E2E (mocked api): new mail and a read elsewhere show in the open tab without a navigation; the unread counts follow;
  without a stream (204) nothing breaks. Desktop and mobile.
- Stack E2E (`STACK_E2E_RESET=1 pnpm test:e2e:stack`): a message appended by a second IMAP client is listed in the open
  tab without a reload (latency printed), the unread count goes up; `\Seen` set by the second client brings it back;
  an archive in a second tab removes the row from the first.

## Must not touch
Server, Caddy, DNS, prod; `docs/HANDOFF.md`, `docs/tasks/README.md` (coordinator).

## Allowed dependencies
None new (pg, Nest, TanStack Query, EventSource are already there).

## Acceptance criteria
- In an open tab a new message appears within about 2 s of the IMAP server having it, without a reload; counts follow.
- User A never receives user B's notices (integration test).
- All checks pass: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int`, `pnpm api:check`, `pnpm build`,
  `pnpm test:e2e`, `STACK_E2E_RESET=1 pnpm test:e2e:stack`.
- Feedback written, every deviation listed; docs updated.
