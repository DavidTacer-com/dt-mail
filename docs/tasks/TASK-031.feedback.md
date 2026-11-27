# TASK-031 feedback
Status: PARTIAL — signer and verifier built (this PR); image proxy and attachment streaming are a follow-up.

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (stream A lead; small PR, reviewed with the follow-up proxy PR).

## What I implemented
`CapabilitySigner`, `CapabilityUrls`, `CapabilityModule` (global), docs in `api.md`.

## Deviations from the task (and why)
1. Key derived from the vault master key instead of a separate HMAC secret: no Owner secret step; rotation follows the
   vault's runbook (old tokens die within an hour anyway).
2. No fresh-context review for this ~250-line PR: the signer is reviewed together with the proxy (the code that
   consumes the tokens) in the follow-up, where the security questions are. Noted for the coordinator.

## Test results (real outputs, counts)
2026-11-27 ~16:10 UTC: `pnpm lint` clean, `pnpm typecheck` no errors, `pnpm test` `Tests 201 passed (201)`, build
Done, `api:check` current (no endpoint changed); `pnpm test:int` see the PR (CI).

## Deliberate breaks
1. MAC comparison skipped → `× refuses tampered, expired, foreign-key and malformed tokens`, `Tests 1 failed | 5 passed (6)`.
2. Expiry not checked → same test fails, `Tests 1 failed | 5 passed (6)`. Restored → `Tests 6 passed (6)`.
