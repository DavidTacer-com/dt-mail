# TASK-030a — Capability URL signer (images, attachments)
Depends on: TASK-005 (vault), TASK-007-1 (principal)
Read first: docs/02-ARCHITECTURE.md §7.3, docs/technical/api.md, docs/technical/vault.md

## Goal
Stream B's message body endpoint can hand the sandboxed iframe signed, cookie-less links to remote images (through the
later image proxy) and attachments. This PR lands the signer and verifier only (coordinator, 2026-11-27: "land the
signer first, so B can call it"); the proxy fetch and attachment streaming follow.

## Scope
- `apps/api/src/capability/capability-urls.ts`: `CapabilitySigner` (sign/verify), `CapabilityUrls` (Nest provider:
  `signImageUrl`, `signAttachmentUrl`, `verify`), global `CapabilityModule`, `CapabilityUnavailableError`.
- HMAC-SHA256, key HKDF-derived from the vault master key (no new secret), 1 h expiry, key versions as in the vault.
- Only absolute http/https image URLs ≤ 2048 chars are signable.

## Tests (unit)
Round trip of both kinds, claims and expiry; tampered payload and MAC, expiry boundary, foreign key, malformed tokens;
rotation (v1 token with v1+v2 ring; new tokens on v2); URL schemes; vault missing.

## Deliberate breaks
MAC comparison skipped; expiry not checked.

## Must not touch
`apps/web`, migrations, infra, secrets. No new dependency.

## Acceptance criteria
All checks green locally and in CI; contract sent to the coordinator for stream B.
