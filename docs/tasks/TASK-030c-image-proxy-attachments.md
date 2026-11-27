# TASK-030c — Image proxy and attachment content (verify side of the capability URLs)
Depends on: TASK-030a (signer), TASK-010 (attachments metadata, `data-dt-src`), TASK-007 (tenants, vault, credentials)
Read first: docs/technical/api.md §Capability URLs, docs/02-ARCHITECTURE.md §7.3, ADR-002, ADR-011, ADR-013, ADR-025

## Goal
The sandboxed mail iframe can show remote images without revealing the user's IP address or user agent to the
sender, and any client can open or download an attachment through a short-lived link without a cookie.

## Scope
### 1. `GET /api/v1/img/<token>` (public, token = permission)
- Token of kind `img`; tenant of the request host = token tenant; user active; message belongs to the user.
- Fetch `claims.url` only: http/https, ports 80/443/8080/8443, no credentials. SSRF guard: resolve, reject when any
  answer is private, loopback, link-local, multicast, reserved or an IPv6 form embedding IPv4 (mapped, compatible,
  NAT64, 6to4, Teredo); pin the checked address for the connection; re-check after each redirect (max 3).
- Caps: 10 MB, 5 s idle, 15 s total. Type from the bytes only (raster formats), never SVG.
- Nothing of the user's request upstream (cookies, referrer, user agent). Response: `Cache-Control: private`,
  `nosniff`, strict CSP with `sandbox`, `Referrer-Policy: no-referrer`.
### 2. `GET /api/v1/attachments/:id/content?disposition=&t=` (public, token = permission)
- Token of kind `att` for this id and disposition; same tenant/user checks; attachment's message belongs to the user.
- Stream the part from IMAP on demand (part id, read-only SELECT, UIDVALIDITY check), mailbox's server profile and
  sealed credential. A small module in the api (`apps/api/src/media/imap-part.ts`); no worker change.
- RFC 5987 filename, `nosniff`, `Content-Disposition` per the token; unsafe types never inline.
### 3. Limits
Per-user concurrency for image fetches, per-mailbox concurrency for IMAP downloads (in process).

## Decisions already made (do not re-decide)
Token format and key (TASK-030a). IMAP is the source of truth; no attachment caching yet (ADR-011, ADR-025: object
storage decided with attachment caching).

## Tests
- Unit: address classification (IPv4/IPv6 ranges, mapped forms, junk), sniffing (SVG/HTML refused), filename header
  (injection, UTF-8), limiter; `fetchRemoteImage` against a local server: pinned connection, no user headers, every
  loopback spelling refused with the real policy, schemes/credentials/ports, mixed DNS answers, DNS rebinding,
  redirect re-check and limit, size and time caps.
- Integration: image proxy (expired, tampered, re-signed URL, wrong kind, malformed, too long, wrong user, other
  tenant's host, suspended user, deleted message, SVG/HTML, redirect to internal host, internal literal) and
  attachments against Dovecot (bytes equal, headers, inline vs forced download, every bad-token case, stale
  UIDVALIDITY, expunged message, folder gone, server down → 503, parallel downloads).

## Must not touch
`apps/web`, `apps/worker`, stream B's tables, migrations (none needed), secrets.

## Allowed dependencies
None new (`node:http`, `node:https`, `node:dns`, `node:net`; `imapflow` already in the api).

## Acceptance criteria
All checks green locally and in CI; both operations in the generated client; deliberate breaks recorded; security
review round recorded in the feedback.
