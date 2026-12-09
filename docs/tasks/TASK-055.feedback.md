# TASK-055 feedback — Osnutki count

## Models used (part — tier — subagent yes/no)
Everything — one session, stream B15 — no subagent.

## What I implemented
- Test first: `drafts-count.int.test.ts` reproduced the mismatch (`GET /views` Drafts total 11, list 7).
- `GET /views` Drafts `totalCount` now comes from `countThreads`, the list's own query; the web takes a mailbox's or a
  domain group's Osnutki number from `GET /threads/count?view=drafts`.

## Root cause
The badge counted draft **locations** in the Drafts folders (`GET /views`, `GET /folders` summed), the list counts
**conversations** matching the Drafts view rule. One conversation with several drafts, or one draft with several IMAP
copies (DT Mail's append, Outlook's extra copies), counts several times; a `\Draft` copy outside Drafts is listed but not
counted. Not causes (checked, both sides already agree): paused mailboxes (both include them, only `removing` is out),
missing folders (both skip them), discarded drafts (locations are removed locally at once), Trash (both skip), other
users (both scope by `user_id`).

## Smetnjak / Arhiv
Not shown as totals (only Osnutki is a total; the others show unread messages), so no bug of this kind. Unread badges
count unread messages, as before.

## Not verified here
Web e2e (Playwright) was not run in this session; CI runs it.
