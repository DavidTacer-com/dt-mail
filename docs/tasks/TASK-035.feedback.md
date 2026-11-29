# TASK-035 feedback
Status: part 1 DONE (PR #108); part 2 DONE in its own PR to `dev` (stream C11).

## Models used (part — tier — subagent yes/no)
- Part 1: plan, implementation, tests, docs — high — no (lead session).
- Part 2: plan, API, web, tests, docs, ADR-049 — high — no (lead session).
- Part 2 design review (independent reviewer, screenshots and DESIGN.md only) — high — yes.

## Pipeline
PR run: see the PR. No deploy (ADR-019).

## Part 1 — open the next conversation (`TASK-035-1-open-next.md`)

### What I implemented
- `_lib/open-next.ts`: `nextOpen` (below, else above, skipping the action's other threads; null when none is left;
  undefined when the open thread is not removed), `advancePlan` (side by side opens it, single pane closes), and the
  `useListOrder` store (the list's order as shown, a pending focus target, the advanced-to id).
- `MailShell` `useAdvance`: called by the thread toolbar, the row hover actions, the bulk bar and Empty Trash before the
  action runs; `router.replace` with or without `thread=`; side by side from 1280 px (`xl`, the layout's own breakpoint).
- `ThreadList` publishes its order, takes the pending focus once the row is shown (the list is hidden below 1280 px until
  the conversation closes), and passes `onRemove` to rows, the bulk bar and the Empty Trash bar.
- `ThreadView` hands a removing action to the shell, skips its subject focus when it was opened by an advance, and in
  search results uses the results' action rules (it used the page view's before).
- Hover bar: `:hover`, focus on the row's link or buttons, or `:focus-visible` on the checkbox (was `focus-within`, so a
  script's focus after a mouse action showed the bar on a row the pointer was not on). Hidden by opacity +
  `pointer-events: none` instead of `display`. The checkbox shows on `:focus-visible` (was `:focus`).

### Deviations
- The first try showed the bar with `group-has-[:focus-visible]` and `display: none`: Tab from a row's link then went
  to `<body>` in Chromium (the rule turned off while focus moved). Switched to opacity, so the buttons stay focusable;
  screen readers now always reach a row's actions.
- `quick-actions.spec.ts` (Unread view): on desktop the bulk archive of the open kept row now opens the next unread
  thread, which marks it read (as opening always does); the test follows that.
- `thread-view.spec.ts`: "archive from the conversation closes it" became "opens the next one".

### Test results (this session, 2026-11-29)
- `pnpm lint && pnpm typecheck && pnpm test`: exit 0 (web: 60 files, 720 tests passed; `open-next.test.ts` 11 passed).
- `pnpm build` (web) done; full `playwright test`: 353 passed, 153 skipped, 0 failed (5.4 min).
  `open-next.spec.ts`: 12 passed, 12 skipped (desktop-only and phone-only cases).

### Deliberate breaks
1. `nextOpen` no longer looked below (`&& false` in the first loop) → `open-next.test.ts`: 5 failed (below, bulk skip,
   not in the list, both `advancePlan` cases); restored → 11 passed.
2. The bar back on `group-focus-within` → `open-next.spec.ts` desktop: 3 failed ("toolbar Archive …", "never on a row
   only focused", "slides under a still pointer": `Expected: false, Received: true`); restored → 11 passed.

### NOT RUN
- `pnpm test:int`, stack E2E: no api/worker/db change.
- Design review: asked for part 2 only.

### Docs updated
`docs/technical/web.md` §Thread list, spec `TASK-035-1-open-next.md`, screenshots `docs/tasks/TASK-035/*-archive.png`.

### Open questions / risks
- The next thread opened by an advance is marked read on open (as any opened thread). Gmail does the same with
  auto-advance.
- A failed action brings the row back but the reading pane stays on the thread it advanced to.

## Part 2 — domain group view (`TASK-035-2-domain-view.md`, ADR-049)

### What I implemented
- API: `domain=` on `GET /threads`, `GET /search` (query) and `POST /views/trash/empty` (body). `scopeMailboxes`
  (`mail.queries.ts`) resolves it from `scopeOf` (the caller's mailboxes only; `Scope.domains`): 404 for a domain without
  the caller's mailboxes, 400 with `mailboxId` or a malformed domain. OpenAPI + `@dt-mail/api-client` regenerated.
- Web: `?domain=` scope through `listHref`/`scopeHref`, `MailShell` (unknown domain → All inboxes), `ThreadList`
  (cache key `@domain`, threads/search/Empty Trash with `domain`, chips with the local part), list header (squares,
  domain, "N nabiralnikov", "Vsi nabiralniki"), sidebar folder counts and list header count summed over the group
  (`useScopeCounts`, `sumViewCounts`, `mailboxesInDomain`). Group header split into a chevron button and a group link.
  Fake api, fixtures `ThreadStore.domainOf`/`inScope` and the e2e mock resolve `domain` like the api. i18n sl/en.
- `domainOf` moved to `_lib/api/threads.ts` (re-exported from `_lib/mailboxes.ts`) so the fake api can use it.
- Follow-up to part 1: `useListOrder.leaving` stops the left conversation's query until the navigation replaces it.
  Under load (full e2e run) the refetch after Empty Trash asked for the deleted open thread before the URL changed
  (one 404 console error, "Empty Trash with an open Trash thread" failed once; 10/10 alone). Fixed here.

### Deviations
- No migration (0030 unused): the per-mailbox keyset queries already serve a group.
- A new message from the group view starts from the default identity (as All inboxes); recorded in the spec.
- `mailbox-groups.spec.ts`/`mailboxes.spec.ts` follow the split header (button named "Nabiralniki v <domain>", group
  link added to the link list). The names check now polls (it raced the first render once in 6 repeats).

### Test results (this session, 2026-11-29)
- `pnpm lint && pnpm typecheck && pnpm test`: exit 0 (web 725 tests). `pnpm api:check`: current.
- `pnpm test:int`: 52 files, 449 tests passed (new `domain-scope.int.test.ts` 6).
- Full `playwright test` before the design-review fix: 368 passed, 159 skipped, 1 failed (the Empty Trash race above,
  then fixed); after the fix `open-next`, `thread-view`, `domain-view`, `quick-actions`: 61 passed; `domain-view`
  after the review change: 18 passed. Final full run on the tree rebased onto dev (after #108): `pnpm lint && pnpm
  typecheck && pnpm test && pnpm api:check && pnpm build` exit 0; `playwright test` 371 passed, 163 skipped, 0 failed (5.8 min).
- Size: about 1260 changed lines (tests, docs, 8 screenshots and 34 generated lines included), over the ~1000 asked.

### Deliberate breaks
1. `scopeMailboxes` returned every mailbox for a domain → `domain-scope.int.test.ts`: 5 failed ("expected [ …(4) ] to
   deeply equal [ …(3) ]", "expected 200 to be 404"); restored → 6 passed.
2. `ThreadList` dropped `domain` from `GET /threads` → `domain-view.spec.ts` desktop: 4 failed; restored → 9 passed.

### Design review
Independent reviewer, round 1: **PASS** (hierarchy 8, composition 8, typography 8, colour 8, layout 8, components 7,
responsive 8, accessibility 7, brand fit 8; no template signals). One Medium change, done: in the group view the row
chips showed "info@zgled-studio.si" where the local part is not unique across domains; they now show the local part
like the sidebar (e2e "row chips in a group show the local part …"). Notes left open: the chevron's hover fill is faint
in the light theme (existing hover token); an empty group view was not shot.

### NOT RUN
- Stack E2E: no worker/IMAP change.

### Docs updated
ADR-049, `docs/technical/api.md` §Domain scope, `docs/technical/web.md` §Multiple mailboxes, `docs/design/DESIGN.md`,
spec `TASK-035-2-domain-view.md`, screenshots `docs/tasks/TASK-035/*-group-*.png`.
