# TASK-075 feedback — icon for a conversation back from snooze
Status: IN REVIEW — PR into `dev`, not merged. The Owner was unavailable and authorized the stream to decide.

## Models used (part — tier — subagent yes/no)
All parts — one lead session — no subagents.

## Product decisions (taken without the Owner)
1. **Icon = the snooze clock in the brand colour**, left of the date, so the Snoozed view's clock and the "back" clock are one family.
2. **Shown only while it explains the position** (wake later than the newest mail, not snoozed again, still in the Inbox); newer
   mail, a new snooze, archive or trash remove it by themselves because the api stops sending `wokeAt`.
3. **Text** "Vrnjeno iz odloženega · <time>" / "Back from snooze · <time>", the time formatted like the Snoozed view and toast.
4. **Open conversation**: a visible line (icon + same text) beside the message count, not only a tooltip, so a phone has it.
5. **Touch**: the shared tooltip never shows on touch; the icon's `aria-label` and the visible line in the conversation cover it.
6. **Unread view** shows the mark too (thread-level condition); judged harmless and consistent.

## Verified in this session
- `pnpm lint`, `typecheck`, `test` (1402 passed), `api:check`, `build`: green.
- `snooze.int.test.ts` and `mail.int.test.ts`: passed. The rest of the api integration run had 74 failures that need the Dovecot
  container (port 1143), which this cloud session does not start; they do not touch this change; CI runs them.
- Playwright `snooze.spec.ts`: 12 passed, 2 skipped (desktop-only tests on mobile).
