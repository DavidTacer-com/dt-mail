# TASK-074 feedback — Reply reminders in one collapsed bar
Status: DONE — PR into `dev`, not merged.

## Models used (part — tier — subagent yes/no)
All parts — standard — no subagents.

## Product decisions (Owner unavailable; authorized)
1. **Collapsible bar, not "2 + še N".** The bar costs one line whatever N is; "2 on top" still puts two tall rows above new
   mail and needs a second control. Recorded as ADR-088.
2. **Collapsed by default**, choice per user in localStorage `dt.nudgesExpanded.<userId>` (like TASK-069).
3. **Opusti vse** = one existing `PUT /nudges/:id/dismissal` per reminder (the api caps the list at 20, `NUDGES_MAX`); no new
   endpoint. If some fail the list is refetched and the error toast shows.
4. **Replied conversation:** the api already clears a reminder at read time when any newer non-draft message exists
   (`packages/db/src/reply-nudges.ts`, ADR-082), so it is not in `GET /nudges` and is a normal row in its date position. I
   added no second client-side rule (the nudges cache is refetched with the lists on every live sync).
5. Collapsed, the reminded conversations are not shown in their date position either (as before, only on top): they are in
   the bar until answered, dismissed or archived.

## Proof (this session)
- `vitest run app/_lib/nudges app/_lib/i18n`: 14 passed. Deliberate break (`withNudges` ignoring `expanded`): 3 tests failed;
  restored, 8 passed.
- `playwright test e2e/nudges`: 15 passed, 1 skipped (desktop-only archive test on mobile), desktop + mobile.
- `tsc --noEmit` (apps/web) clean; eslint on touched files clean.
- Fixture data only; no mail content, addresses or subjects added.
