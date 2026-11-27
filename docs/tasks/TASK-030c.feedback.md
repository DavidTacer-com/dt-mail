# TASK-030c feedback
Status: BUILT — image proxy and attachment content behind capability URLs (verify side of TASK-030a).

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead).
- Security review round 1 — high — yes (fresh context, read-only, read the code).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented
- `apps/api/src/media/`: `ssrf.ts` (address classification, `FetchPolicy`), `safe-fetch.ts` (pinned, re-checked,
  capped fetch), `sniff.ts` (raster types by bytes), `limiter.ts` (per-key concurrency), `owner.ts` (tenant/user checks,
  client-gone helpers), `image-proxy.controller.ts` (`GET /api/v1/img/:token`), `imap-part.ts` (one part from IMAP),
  `attachments.controller.ts` (`GET /api/v1/attachments/:id/content`), `media.module.ts`, `media.dto.ts`.
- `AuthModule` exports `TenantResolver`; `MediaModule` in `app.module.ts`; both operations in `PUBLIC_OPERATIONS` of
  `openapi.test.ts`; generated client updated.
- Docs: `api.md` §Image proxy and attachment content; consumer note in `capability-urls.ts`.

## Files changed (path — why)
- `apps/api/src/media/*` — new endpoints and their tests.
- `apps/api/src/app.module.ts`, `apps/api/src/auth/auth.module.ts` — module wiring, shared tenant resolver.
- `apps/api/src/openapi.test.ts` — the two public operations.
- `apps/api/src/capability/capability-urls.ts` — comment only.
- `packages/api-client/openapi.json`, `src/schema.ts` — generated.
- `docs/technical/api.md`, `docs/tasks/TASK-030c-*.md`, this file.

## Deviations from the task (and why)
1. Every image failure is 404, also a refused (internal) target. The brief did not fix status codes; a separate 403 would
   let any user map the server's internal DNS names with self-mailed URLs (review finding 3).
2. Attachments: PDF and `text/plain` are never inline, and every download is `application/octet-stream`; `Cache-Control`
   for attachments is `no-store` (the brief said `private` for the proxy, which images keep). Review findings 5, 6, 7, 8.
3. IMAP code for the download is a small module in the api (`imap-part.ts`), not in the worker: it is a read, no worker
   change was needed, so no ownership question for the coordinator (confirmed by the coordinator for TASK-018: "Attachment
   download in 030c is a read and stays as you have it").
4. HTTPS upstream is not covered by an automated test (no local CA); the pinned lookup is the same code path for
   `https.request` (options pass through to `tls.connect`; SNI and certificate check use the URL's host name). Checked by
   the reviewer by reading Node's code path, not by a test.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test` — media unit tests pass (ssrf, sniff, filenames, limiter, `fetchRemoteImage` against a local server).
- `pnpm env:up && pnpm env:seed && pnpm test:int` — `image-proxy.int.test.ts`, `attachments.int.test.ts` pass.

## Test results (real outputs, counts)
Before review (2026-11-27 ~17:05–17:10 UTC): `pnpm lint` clean, `pnpm typecheck` no errors, `pnpm test`
`Tests 309 passed (309)`, build Done, `api:check` current, `pnpm test:int` `Test Files 24 passed (24)`,
`Tests 205 passed (205)`.
After review fixes: see "Review round 1". CI: see the PR.

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each restored afterwards; the file was copied back and the suite passed again.
| # | Break | Failing output |
|---|---|---|
| B1 | only the first DNS answer checked | `× a host with any internal answer is refused as a whole`, `Tests 1 failed \| 6 passed (7)` |
| B2 | pinned `lookup` removed (system DNS) | `× fetches through the pinned address …`, `× DNS rebinding …`, `× redirects …`, `× size and time caps …`, `Tests 4 failed \| 3 passed (7)` (the fake names do not resolve in system DNS, so every hop through the fake resolver fails; the rebinding test also asserts one resolution per hop) |
| B3 | redirect target not re-checked | `× redirects: checked again on every hop, at most 3`, `Tests 1 failed \| 6 passed (7)` |
| B4 | 169.254.0.0/16 removed from the block list | `× refuses 169.254.169.254`, `Tests 1 failed \| 55 passed (56)` |
| B5 | no sniff gate (unknown bytes served as SVG) | `× SVG and HTML are never served; …`, `Tests 1 failed \| 3 passed (4)` |
| B6 | image: message owner (user) not checked | `× wrong user, another tenant's host, …`, `Tests 1 failed \| 3 passed (4)` |
| B7 | host tenant not compared with the token's | same test fails, `Tests 1 failed \| 3 passed (4)` |
| B8 | disposition taken from the query | `× bad tokens: expired, tampered, wrong kind, …`, `Tests 1 failed \| 4 passed (5)` |
| B9 | inline allowed for every type | `× an inline image is inline; HTML asked inline is still a download …`, `Tests 1 failed \| 4 passed (5)` |
| B10 | UIDVALIDITY ignored | `× stale UIDVALIDITY, a message gone …`, `Tests 1 failed \| 4 passed (5)` |
| B11 | (after review) filename cut by UTF-16 units | `× long names are cut by code points …`, `Tests 1 failed \| 7 passed (8)` |
| B12 | (after review) `auth_failed` mailbox not refused | `× stale UIDVALIDITY, … an unreachable server is 503`, `Tests 1 failed \| 4 passed (5)` |

## Review round 1 (fresh-context high-tier security review: 1 bug, 5 risks, 4 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: a 255-unit slice could split an emoji → `encodeURIComponent` threw → 500 after `Content-Type` was set | cut by code points, lone surrogates replaced by U+FFFD; every header value built before the first `setHeader`; unit test (B11). My first fix used a regex without the `u` flag, which also replaced both halves of a valid pair: the new test caught it |
| 2 | risk: `auth_failed` mailboxes still logged in on every download (mail server may ban the api's IP) | 503 without a login attempt; test (B12) |
| 3 | risk: 403 vs 404 maps internal DNS names | one 404 for every fetch failure; test compares the bodies of a refused and an unresolvable target |
| 4 | risk: no process-wide cap, no cancellation when the client leaves | second limiter (32 running, 500 waiting); queued requests of a departed client are skipped; the fetch is aborted on `close` (signal into `fetchRemoteImage`); unit test for the abort |
| 5 | risk: PDF inline on the app origin without `sandbox` | PDF is a download |
| 6 | risk: attachments in the disk cache for an hour | `Cache-Control: no-store` for attachments (images keep `private, max-age=3600`) |
| 7 | nit: `text/plain` inline without charset | text is a download |
| 8 | nit: forced downloads kept the stored type | `application/octet-stream` for every download; test |
| 9 | nit: peer check comment overstated it | comment says defence in depth |
| 10 | nit: pins the first answer, often IPv6 | IPv4 answer preferred (all answers are checked anyway); unit test |
Checked and fine per the reviewer: IP literal spellings, IPv6 forms, all-answers rule, pinning for http and https,
`lookup` with `all: true` (Happy Eyeballs), proxy env vars ignored with `agent: false`, redirect re-check and limit,
size/time caps, sniffing, headers, token checks, authorization joins, limiter slot accounting, stream closing, logs.

After the fixes (2026-11-27 ~17:20–17:30 UTC): `pnpm lint` clean, `pnpm typecheck` no errors, `pnpm test`
`Tests 313 passed (313)`, build Done, `api:check` current, `pnpm test:int` `Tests 205 passed (205)`.

## NOT RUN (item — reason)
- HTTPS upstream test — no local CA in the test setup (deviation 4).
- Positive test of a non-default tenant's own host (fetch cannot set `Host`); the mismatch case is tested.

## Docs updated
`docs/technical/api.md` (§Image proxy and attachment content, consumer note), spec, this file.

## Open questions / risks
- Limits are per process; with several api replicas the totals multiply (one replica on prod today).
- Attachments are fetched from IMAP on every click (no cache, ADR-011/025); caching comes with object storage.
- Stream B's message read endpoint must sign image URLs with `signImageUrl` and attachment links with
  `signAttachmentUrl`; cid images are attachment URLs with `inline`.

## Suggested commit message
feat: image proxy and attachment content behind capability URLs (TASK-030c)
