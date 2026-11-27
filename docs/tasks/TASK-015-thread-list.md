# TASK-015 — Thread list
Depends on: TASK-014, TASK-014b; endpoints from TASK-031 (stream B2, in progress)
Read first: docs/technical/web.md, docs/technical/api.md (pagination, CSRF, errors), docs/design/DESIGN.md, ADR-013

## Goal
The user sees the conversations of a view (unified or one mailbox), newest first, scrolls into older ones, selects
several and archives, deletes, marks read/unread, stars or reports spam; every action shows at once and can be undone.

## Scope
### 1. Contract (agreed with the coordinator, 2026-11-27; built by stream B2 in TASK-031)
- `GET /api/v1/threads?view=&mailboxId=&unread=&limit=&cursor=` → `{ items: ThreadSummary[], nextCursor }`, newest first.
- `POST /api/v1/threads/actions { threadIds, action }` → `{ items: ThreadSummary[] }` (CSRF header; unknown ids → 404
  for the whole request). Actions: markRead, markUnread, star, unstar, archive, moveToInbox, trash, untrash, spam,
  notSpam. Undo = the inverse action.
- Web: `GET /threads` through the generated client (landed with TASK-031-1 during this task); the actions call uses
  plain fetch in `live.ts` until the endpoint exists.
### 2. List (`ThreadList.tsx`)
- Infinite list (TanStack `useInfiniteQuery`, key `["threads", view, mailbox|all]`), sentinel + "Naloži starejše".
- Row (DESIGN.md): checkbox, unread block, sender (+ message count), subject, snippet, date (`listDate` in
  `@dt-mail/core`), star and attachment marks; quick actions on hover/focus (desktop).
- Per-mailbox filter: sidebar mailbox links set `?mailbox=`; header shows the mailbox and "Vsi nabiralniki".
- States: loading, error with retry, empty.
### 3. Actions
- Bulk bar (toolbar) for the selection: actions by view (`actionsFor`), select all (tri-state), clear.
- Optimistic: threads leaving the view vanish (`staysInView`), flag changes apply (`applyAction`); rollback + error
  toast on failure; success toast with "Razveljavi" (inverse action); view counts and lists refetched afterwards.

## Decisions already made (do not re-decide)
- Gmail interaction model, own look (ADR-009, ADR-026); one toast at a time; undo via inverse action.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: inverse actions, view membership, local effects, store paging/filters/moves/404, `actionsFor`, `listDate`.
- E2E (live client, mocked `/api/v1` backed by the same store): list order and unread marks, infinite scroll cursor,
  bulk archive + undo (requests and CSRF asserted), mark read reflected in the store, rollback on 500, select all /
  clear, mailbox filter, row quick action, empty view.

## Acceptance criteria
- E2E as above on desktop and mobile; real-server E2E ("archive, undo, mark read reflected on server") follows when
  TASK-031 lands (the store is the stand-in).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
