# TASK-055 — Osnutki count equals the conversations in the list (bug)
Depends on: TASK-018h (what the Drafts view lists), TASK-045 (`GET /threads/count`), TASK-035-2 (scopes)
Read first: docs/00-MANIFEST.md; docs/technical/api.md §views; docs/technical/web.md (sidebar counts)

## Goal
Owner, 2026-12-09: "zakaj mi kaže, da imam 22 osnutkov?" The sidebar showed "Osnutki 22" (All inboxes), the Osnutki list
7 conversations.

## Cause
The sidebar's Osnutki number was `totalCount` of `GET /views` (All inboxes) or of `GET /folders` summed (a mailbox, a
domain group): the number of **message locations** in the Drafts folders. The list counts **conversations** with a
location the Drafts view takes (`viewCondition`: a Drafts folder, or `\Draft` outside Trash/Junk). They differ whenever
a conversation has more than one draft, or a draft more than one copy (DT Mail's draft appended to IMAP, Outlook's
several copies, long threads), and the other way when a `\Draft` copy sits outside Drafts (listed, not counted).

## Decision (unit)
The Osnutki number is the number of conversations the Osnutki list shows for the same scope (one mailbox, a domain group,
All inboxes). It is computed by the list's own query (`countThreads` → `viewScope` → `viewCondition`), not by a second
WHERE. Other counts keep their meaning (unread messages); Smetnjak/Arhiv are not shown as totals (only drafts is in
`TOTAL_VIEWS`), so they cannot show this bug; Trash's `totalCount` (messages) is deliberately messages (empty trash).

## Scope
- API: `GET /views` Drafts `totalCount` = `countThreads({ view: "drafts" }).threads`. `GET /folders` is unchanged (a
  folder counts its locations).
- Web: `useScopeCounts` takes the Osnutki number of one mailbox / a domain group from `GET /threads/count?view=drafts`
  (key `["views","drafts",…]`, refreshed by every live update that refreshes the counts); All inboxes uses `GET /views`.
- No migration, no new endpoint, no OpenAPI change.

## Tests
`apps/api/src/mail/drafts-count.int.test.ts`: a long thread with three drafts, one draft with two copies, a plain draft,
a `\Draft` copy in Archive, a draft only in Trash, a second mailbox in the same domain, a paused mailbox (`auth_failed`)
and a discarded draft whose location is gone; for each scope (3 mailboxes, a domain, All inboxes) the count equals the
list; `GET /views` equals the All inboxes list (failed with 11 vs 7 before the fix); the folder row still counts locations.

## Acceptance criteria
- Every Osnutki number equals the rows of the Osnutki list for the same scope.
