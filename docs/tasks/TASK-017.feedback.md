# TASK-017 feedback (part 1: server)
Status: DONE in a PR to `dev` (TASK-017-1), not merged by the stream (coordinator reviews and merges). Part 2 (web
client, e2e, stack E2E flow) follows in TASK-017-2 (`TASK-017-2.feedback.md`); the split keeps each PR under ~1500 lines.

## Models used (part — tier — subagent yes/no)
- Design, spec, ADR, implementation, tests, docs — high — no (lead session, stream A4).

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## What I implemented
1. **Signal.** `recordChange` / `recordChanges` (`packages/db/src/changes.ts`) send `pg_notify('dt_changes',
   '<tenant>:<user>:<seq>')` in the writer's transaction; the bulk writer sends one per user with its highest seq.
   Postgres delivers them only on commit, in commit order, never on rollback. `parseChangeNotice` validates payloads.
2. **Listener.** `listenChanges` (`packages/db/src/listener.ts`): one connection outside the pool, `LISTEN dt_changes`,
   reconnect 1 s → 30 s, `up` / `down` states. `connectionConfig` is now shared with `createDb` (same libpq rules).
3. **Hub + stream.** `RealtimeHub` (`apps/api/src/sync/realtime.hub.ts`): lazy listener, per tenant + user fan-out,
   cap 8 per user, `resync` to every stream after a listener (re)connect, all streams ended before shutdown.
   `GET /api/v1/sync/events` (`sync-events.controller.ts`): SSE with `ready` `{cursor}`, `changes` `{seq}`, `resync`,
   `: ping` every 25 s, `retry: 3000`, `no-store, no-transform`, `X-Accel-Buffering: no`; same-origin rule
   (`assertSameOrigin`, extracted from the sign-in guard in `auth.controller.ts`, same behaviour there); 429 over the
   cap; session re-check every 60 s without touching idle expiry; 64 KB buffer cut; events before `ready` folded into a
   `resync` after it (found by the tests: the listener's first `up` arrived while the head was read, and a write before
   the headers broke the response).
4. **Caddy.** No change needed; verified (below). `docs/SERVER.md` §B.1 note replaced.
5. **Docs.** ADR-042, spec `TASK-017-realtime.md`, `api.md` §Live, architecture §1/§2/§9/§10, `SERVER.md` §B.1.

## Files changed (path — why)
- `packages/db/src/changes.ts` — notice; `listener.ts` (new) — LISTEN with reconnect; `client.ts` — `connectionConfig`;
  `index.ts` — exports; `listener.int.test.ts` (new).
- `apps/api/src/sync/{realtime.hub,sync-events.controller}.ts` (new), `sync.module.ts`; `sync-events.int.test.ts` (new).
- `apps/api/src/auth/auth.controller.ts` — `assertSameOrigin` extracted.
- `packages/api-client/{openapi.json,src/schema.ts}` — regenerated (`GET /sync/events`).
- `docs/03-DECISIONS.md`, `docs/02-ARCHITECTURE.md`, `docs/technical/api.md`, `docs/SERVER.md`,
  `docs/tasks/TASK-017-realtime.md`, this file.

## Deviations from the task (and why)
- **Postgres NOTIFY instead of Redis pub/sub** for the "user X has changes up to seq N" signal (ADR-042). A Redis
  publish from application code cannot be tied to the commit without an after-commit hook at each of the 17 call
  sites that record changes; NOTIFY from inside `recordChange(s)` is delivered exactly on commit, covers api and worker
  without touching a call site, and needs no new dependency (the repo has no Redis client yet). Payload: ids and a seq
  only, as asked.
- **SSE instead of WebSocket** — the brief left the choice open; reasons in ADR-042.
- **No migration**: 0025 not taken (no schema change).
- Split into two PRs (server here, web next), as the brief allows for > 1500 lines.

## New dependencies
None.

## How to verify (command — expected result)
- `pnpm env:up && pnpm test:int -- packages/db/src/listener.int.test.ts apps/api/src/sync/` — 20 passed.
- `pnpm api:check` — no drift.

## Test results (real outputs, this session)
- `npx vitest run --config vitest.int.config.ts apps/api/src/sync/ packages/db/src/listener.int.test.ts` →
  `Tests  20 passed (20)` (sync 7 + events 8 + listener 5).
- `pnpm test` → `Test Files  54 passed (54)`, `Tests  582 passed (582)` (with part 2's unit tests in the tree).
- `pnpm test:int` → `Test Files  42 passed (42)`, `Tests  380 passed (380)`.
- Caddy (prod block from `SERVER.md` §B.1 verbatim, `:8080` instead of the domain, `caddy:2.10-alpine` v2.10.2, a Node
  SSE server with our headers behind it, `curl -N -H 'Accept-Encoding: gzip, zstd'`): events at 05.55, 06.51, 07.51,
  08.51 s — one per second as sent, no `Content-Encoding`. With `Cache-Control: no-store` only (no `no-transform`) also
  one per second. So the block needs no change.
- Stack E2E with part 2 in the tree: `STACK_E2E_RESET=1 pnpm test:e2e:stack` → `8 passed (1.4m)`, the realtime flow
  printed `new message listed 855 ms after the APPEND` (IMAP → worker IDLE sync → NOTIFY → SSE → replay → list).

## Deliberate breaks
1. Hub fans every notice out to every stream → `× opens with retry and a ready cursor; a change reaches only its own
   user's streams` (`expected [ { seq: '1' } ] to deeply equal [ { seq: '2' } ]`: bob got alice's notice) → restored →
   8 passed.
2. Origin check removed → `× answers 401 without a principal and 403 for a cross-site Origin …` (and the following
   tests, whose slots the wrongly opened streams held) → restored → passed.
3. `recordChanges` sends no notice → `× recordChanges sends one notice per user with that user's highest seq`
   (`expected 1 to be 2`) → restored → passed.
4. Session re-check ignores `revoked_at` → `× ends the stream when its session is revoked …` (`expected false to be
   true`) → restored → passed.
After restoring all: `Tests  20 passed (20)`.

## NOT RUN
- On prod — never by the agent. HTTP/2 through a real certificate was not run locally (the test used plain HTTP to
  Caddy); SSE over HTTP/2 is ordinary streaming and Caddy's `text/event-stream` flush applies to both.

## Open questions / risks
- The stream cap is per api process; there is one on prod. Several api processes would need a shared counter.
- NOTIFY serialises the commit step of transactions that record changes (a short global lock); fine at this scale.
- Drafts are not in `changes` yet, so a draft saved elsewhere does not appear live (unchanged from before).
