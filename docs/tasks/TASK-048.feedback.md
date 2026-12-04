# TASK-048 feedback — Push notifications like Gmail's

Stream B13. Synthetic data only (example.test fixtures).

## What I implemented
- `newMailPayloads()` in `@dt-mail/push`: per-message payloads (newest 3, oldest first) + one "še N …" summary first; hidden
  content returns the unchanged single count payload. Body = subject (≤ 80) + "\n" + snippet, ≤ 160 in all. Tag per message.
- Worker claim reads `messages.snippet`, orders by arrival (`received_at`, not insert order) and waits (≤ 15 s cap) for the
  fetched body so the snippet exists; sends each payload in turn. i18n `push.more.*` (sl, en).
- ADR-058 amendment (no new ADR number, avoids clashes between streams), `push.md`, task file.

## Decisions to confirm
- **Body limit kept at 160** (not raised to ~200): I cannot test an iPhone from a cloud session; iOS lock screens show about four
  lines and truncate the rest, so 200 would only add text that is cut. If the Owner sees the text cut too early, raise
  `BODY_MAX` (one constant; payload has ~2.8 kB headroom).
- **Newest 3 shown, older ones summarised**, summary sent first so it sits beneath. Gmail does similar grouping.
- A notification whose snippet is not ready after 15 s goes out with the subject only (no empty line).

## Test results (this session)
| Check | Result |
|---|---|
| `pnpm lint`, `pnpm typecheck` | clean |
| `pnpm test` | 87 files, 1080 tests pass |
| `vitest --config vitest.int.config.ts apps/worker/src/push` | 11 passed |

Not run locally: full api/web e2e (no API or UI change); CI covers them.

## Open
- Owner to check on the iPhone after the next release: stacking of several notifications and where the text is cut.
