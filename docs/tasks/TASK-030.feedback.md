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

### Review round 1 (part b, fresh-context high-tier review: 1 bug, 5 risks, 4 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: logo path `/\evil.example/…` accepted; browsers read it as another host | path must not start with `//` or `/\`; backslash never allowed; test. Break: old check → `× keeps https or same-host logo URLs …` |
| 2 | risk: accepted https logo could break out of a CSS `url()` | URL normalized (`URL.href`), only URL-safe characters (no `()'"{};\`, space, backtick), no credentials; clients use it as `<img src>` only (documented) |
| 3 | risk: unbalanced parentheses in token values | balanced-parentheses check; clients use `style.setProperty` (documented); tests |
| 4 | risk: one failing or new folder kept the mailbox "syncing" forever | sync state by the inbox's first sync only; test (stuck extra folder, synced non-inbox folder) |
| 5 | risk: starred counted Trash/Junk and vanished folders | starred needs a location in a present folder outside Trash and Junk; test. Break: filter off → `× views sum roles …` |
| 6 | risk: count queries scan all locations at 10k+ messages | partial indexes on stream B's tables proposed to the coordinator (`message_locations (folder_id) where not seen`, `messages (mailbox_id) where flagged`) — not added here (B owns those tables) |
| 7 | nit: counts per location | wording in `api.md` |
| 8 | nit: counts typed `number` | `integer`, `minimum: 0` |
| 9 | nit: upper-case UUID → 400 | case-insensitive; test |
| 10 | nit: no-primary-mailbox case untested; theme not restored | test added; theme reset |

After review round 1 (2026-11-27 ~16:43 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 205 passed (205)`, build
Done, `api:check` current, `pnpm test:int` `Tests 181 passed (181)` (account: 8).
