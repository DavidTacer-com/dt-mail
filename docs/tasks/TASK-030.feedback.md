# TASK-030 feedback
Status: PARTIAL — part a (signer, PR #41) merged; part b (this) built on `feat/TASK-030-account-endpoints`; image proxy
and attachment streaming next.

## Part b — me, mailboxes, folders, views, identities

### Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no. Final review — high — fresh-context subagent.

### What I implemented
`/me` user + tenant (public theme), `AccountController` with `/mailboxes`, `/folders`, `/views`, `/identities`, DTOs,
generated client.

### Deviations from the task (and why)
1. Unified counts as a separate `GET /views` (C accepted either).
2. Counts are messages, not threads (threads are stream B's, not built yet); documented in `api.md`.
3. `user.name` is the primary mailbox's display name (users have no name column; nothing new stored).
4. `/me` keeps its earlier fields (`userId`, `tenantId`, `locale`, `mailboxes`) next to the new ones: no breaking change.

### Test results (real outputs, counts)
2026-11-27 ~16:36 UTC: lint clean, typecheck no errors, `pnpm test` `Tests 205 passed (205)`, build Done, `api:check`
current (regenerated), `pnpm test:int` `Tests 180 passed (180)` (account: 7).

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. User filter removed from `/folders` → `× folders with unread and total counts …`, `× another user's mailbox id is
   404 …`, `Tests 2 failed | 5 passed (7)`.
2. Mailbox ownership check off → `× another user's mailbox id is 404 …`, `Tests 1 failed | 6 passed (7)`.
3. User filter removed from starred → `× views sum roles … others' mail is not counted`, `Tests 1 failed | 6 passed (7)`.
Restored → `Tests 7 passed (7)`.
