# TASK-048 — Push notifications like Gmail's
Depends on: TASK-022 (Web Push, ADR-058)
Read first: docs/00-MANIFEST.md, ADR-058 (+ its 2026-12-04 amendment), `packages/push/src/payload.ts`, `apps/worker/src/push/dispatch.ts`, `docs/technical/push.md`

## Goal
Owner (2026-12-04): "Lahko naredimo, da bo pri push iste informacije kot vidiš pri gmail?" Gmail's iOS notification: sender as
title, subject, start of the text, one notification per message.

## Scope (only while "Skrij vsebino v obvestilih" is off; hidden mode unchanged)
1. Body = subject, line break, the list snippet; title = sender; whole body ≤ 160 characters (subject ≤ 80), title ≤ 80.
2. A burst sends one notification per message, the newest 3, each its own tag; more than 3 → one extra "še N novih sporočil".
   Hidden content keeps the single count notification.
3. Rate limits, dedupe, at-most-once, badge, 3 kB, encryption unchanged; nothing about payloads, endpoints, addresses or text
   is logged. The burst also waits (≤ the existing 15 s cap) for the bodies, because the snippet exists after the body fetch.
4. i18n sl/en (`push.more.*`). ADR-058 amendment, `push.md`. No migration, no API change, service worker unchanged
   (it already shows `body` as given).

## Tests
- Unit (`packages/push`): subject + snippet, whitespace, clipping within BODY_MAX incl. emoji and long subject, 3 + summary
  split with plurals and mailboxes, hidden mode (no mail text), tags per message.
- Worker integration (`apps/worker/src/push/push.int.test.ts`): per-message notifications decrypt with subject and snippet,
  at most once, logs free of text; hidden content one count; 5 messages → summary + newest 3 in order, repeats never duplicate.

## Must not touch
HANDOFF, the task index, migrations, the API.

## Acceptance criteria
- A lock screen shows sender, subject and the start of the message per message; hidden mode shows no mail text.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, worker push integration tests pass; `ci-ok` green.
