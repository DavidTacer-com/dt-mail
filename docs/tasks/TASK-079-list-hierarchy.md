# TASK-079 — A calmer, clearer mail list

**Owner (2026-12-23):** "ko gledaš seznam je tk vse enako, enaka velikost, poglej recimo kako ma outlook, pa naredi malo
bolj lepo za oči, pregledno". Sender, subject and preview had the same size and weight; Outlook was the reference.

## Scope (web only, no api change, no migration)
- **Three steps of weight in a row:** sender 16 px, always semibold (bold when unread); subject 14.5 px, regular
  (semibold when unread); preview 13.5 px muted; date 12.5 px. A little more air (2 px between sender and subject; a row stays within 81 px).
- **Date sections** like Outlook: Danes, Včeraj, Ta teden, Prejšnji teden, Ta mesec, Prejšnji mesec, Starejše
  (`dateGroup` in `@dt-mail/core`, weeks start on Monday, by calendar day). A header `li[data-date-group]` where the
  section changes. Not over the reply reminders pinned on top, not in Odloženo (sorted by wake time). Keys, focus and
  selection skip it (they select `li[data-thread-id]` / `li[data-sub-row]`).

## Proof
`e2e/list-hierarchy-shots.spec.ts` (with `SHOTS_DIR`), desktop and phone, light and dark.
