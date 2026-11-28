# TASK-030a feedback
Status: PARTIAL — signer and verifier built (this PR); image proxy and attachment streaming are a follow-up.

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (stream A lead; small PR, reviewed with the follow-up proxy PR).

## What I implemented
`CapabilitySigner`, `CapabilityUrls`, `CapabilityModule` (global), docs in `api.md`.

## Deviations from the task (and why)
1. Key derived from the vault master key instead of a separate HMAC secret: no Owner secret step; rotation follows the
   vault's runbook (old tokens die within an hour anyway).
2. Task id TASK-030a (coordinator; first part of TASK-030), first pushed as `feat/TASK-031-capability-urls` — that
   branch is abandoned (no PR), the PR comes from `feat/TASK-030a-capability-urls`.
3. One shared vault per process (`VaultModule`, global) instead of a second lazy instance (review finding 6).

## Test results (real outputs, counts)
2026-11-27 ~16:10 UTC: `pnpm lint` clean, `pnpm typecheck` no errors, `pnpm test` `Tests 201 passed (201)`, build
Done, `api:check` current (no endpoint changed); `pnpm test:int` see the PR (CI).

## Deliberate breaks
1. MAC comparison skipped → `× refuses tampered, expired, foreign-key and malformed tokens`, `Tests 1 failed | 5 passed (6)`.
2. Expiry not checked → same test fails, `Tests 1 failed | 5 passed (6)`. Restored → `Tests 6 passed (6)`.

## Review round 1 (fresh-context high-tier review: 1 bug, 4 risks, 3 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: URLs with characters that JSON/UTF-8 inflate gave tokens over 4096 chars that never verified | the token carries `URL.href` (ASCII), ≤ 2048; sign() refuses tokens over `MAX_TOKEN`; tests at the limit and with `é`/`"` |
| 2 | risk: `img` and `att` tokens interchangeable in `verify` | `verify(token, kind)` returns the narrowed type and checks field shapes; tests. Break: kind check off → `× an image token is no attachment token …` |
| 3 | risk: consumer obligations unstated | listed in `api.md` §Capability URLs |
| 4 | risk: tokens in logs and Referer | documented (no URL logging; proxy sends `Referrer-Policy: no-referrer`) |
| 5 | risk: `..` as attachment id escapes the path | UUID required for `attachmentId` and `messageId`; tests |
| 6 | nit: second vault instance | shared `VaultModule` |
| 7 | nit: 4 spellings of the MAC accepted | canonical encoding required; test with a sibling spelling. Break: check off → `× refuses tampered, … non-canonical …` |
| 8 | nit: tests that could not fail, gaps | vault-missing test uses a valid token; kind, shape, version, length and id cases added |

After the fixes (2026-11-27 ~16:22 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 204 passed (204)`, build Done,
`api:check` current, `pnpm test:int` `Tests 159 passed (159)` (sign-in tests with the shared `VaultModule`).
Note: the first kind-check break did not fail (shape checks also rejected the cross-kind token); a test with a token
carrying both kinds' fields was added and then fails: `× an image token is no attachment token and vice versa`,
`Tests 1 failed | 8 passed (9)`.
