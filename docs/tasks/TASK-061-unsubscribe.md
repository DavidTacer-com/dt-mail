# TASK-061 — One-click unsubscribe
Depends on: TASK-009 (envelopes), TASK-016 (thread view), TASK-019 (send pipeline), TASK-030c (SSRF guard)
Read first: docs/00-MANIFEST.md, ADR-080, `apps/api/src/media/safe-fetch.ts`, `apps/api/src/drafts/outbox.service.ts`

## Goal
When a received message carries `List-Unsubscribe` (RFC 2369), the thread view shows "Odjava od prejemanja"
(Unsubscribe) next to the sender. One click (after a confirm dialog) unsubscribes the way the header offers, and the
message remembers it. Security is the core: the server-side POST is an SSRF surface.

## Scope
- **Sync** (worker): the envelope fetch also asks for `List-Unsubscribe` and `List-Unsubscribe-Post`; the first https URI,
  the first `mailto:` URI and the RFC 8058 one-click flag are stored on `messages` (migration 0050). Rows stored earlier
  are backfilled by a bounded step of the sync runner (last 90 days, 500 per batch, once a minute per mailbox, header
  fields only, read-only SELECT); older rows are settled without IMAP.
- **API**: `MessageMetaDto.unsubscribe` (`method` one_click | mailto | link, `url` only for link, `address` only for
  mailto, `unsubscribedAt`, `unsubscribedVia`; null for the user's own copies). `POST /messages/:id/unsubscribe` with no
  body: one_click → the server POSTs `List-Unsubscribe=One-Click`; mailto → the server sends the unsubscribe mail from the
  receiving mailbox through drafts + outbox (no undo wait); link → records only. Idempotent after success. New error code
  `unsubscribe_failed` (502). OpenAPI + api-client regenerated.
- **SSRF guard** (one-click): https on port 443 only; every DNS answer must be public (loopback, private, link-local,
  CGNAT, metadata, ULA, mapped IPv4 refused); the connection is pinned to the checked address and the peer re-checked;
  redirects never followed; 5 s for the whole request; no cookies, credentials, referrer or user data; the response body
  is never read or returned; the target comes only from the stored header of a message in the caller's own mailboxes.
- **Limits**: one request per user at a time, 8 per process; 30 network/mail unsubscribes per user per hour, 200 per day
  (counted in `audit_log`); the mailto path also passes the normal send limits.
- **Web**: `UnsubscribeButton` in the message header (not drafts, not own copies), confirm dialog with per-method copy
  (sl, en), toast on success and failure, "Odjavljeno od prejemanja" / "Stran za odjavo odprta" afterwards. The link
  method opens the page with `noopener,noreferrer` (https only, checked again in the client).
- ADR-080; docs `api.md`, `database.md`, `sync-engine.md`, `web.md`.

## Out of scope (decided, see the feedback)
"Also archive / move to spam" after unsubscribing; http (non-TLS) unsubscribe links; DKIM verification of the header;
unsubscribe from the MCP tools.

## Tests
- Worker unit `unsubscribe.test.ts` (parser); integration `unsubscribe.int.test.ts` (sync stores the headers; backfill in
  batches; old mail settled without IMAP).
- API unit `one-click.test.ts` (POST body and headers, no redirect follow, timeout, error status, every refused target
  under the production policy), `mailto.test.ts` (only first address, subject, body; no header injection); integration
  `unsubscribe.int.test.ts` (each method, idempotency, request body ignored, SSRF refusals with the production policy and a
  mixed-answer host, own copy and other user's message, rate limit).
- Web unit `unsubscribe.test.ts`; e2e `unsubscribe.spec.ts` (desktop + mobile): one-click with cancel, confirm, reload;
  refused one-click and retry; mailto copy; link opens a tab without an opener; own message has no button.

## Acceptance
Lint, typecheck, unit, integration, build, e2e green; `ci-ok` green on the PR.
