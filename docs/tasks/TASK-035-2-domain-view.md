# TASK-035-2 — Domain group view
Depends on: TASK-033-1/3 (mailbox switcher, domain groups), TASK-020-2 (search UI), TASK-023-1 (Empty Trash), TASK-034
(Tooltip), TASK-035-1 (open next)
Read first: docs/technical/web.md §Multiple mailboxes, §Search; docs/technical/api.md §Threads, §Search;
`TASK-033-3-domain-groups.md`, `TASK-033-3.feedback.md`; ADR-027, ADR-043, ADR-045, ADR-049

## Why (Owner, on prod, 2026-11-29)
Clicking a domain group header in the sidebar (e.g. "petprep.si") should show the mail of all that domain's mailboxes
together, like "Vsi nabiralniki" but limited to the group.

## Scope
### 1. API (ADR-049)
- `domain=<domain>` on `GET /threads` and `GET /search` (query) and `POST /views/trash/empty` (body): the caller's own
  mailboxes whose address is in the domain (after the last `@`, trimmed, lower case). One helper, `scopeMailboxes`.
- A domain the caller has no mailbox in → 404 (also when another user has mailboxes there); with `mailboxId` → 400;
  1–253 characters without space, `@` or `/` → else 400. Keyset pagination as All inboxes.
- OpenAPI descriptions; `@dt-mail/api-client` regenerated. No migration.
### 2. Web
- Group header: two controls. The chevron is a `button` ("Nabiralniki v <domain>", `aria-expanded`, `aria-controls`,
  tooltip) that only opens and closes. The domain with the unread sum is a link to `?domain=<domain>` (tooltip "Pošta
  vseh nabiralnikov v <domain>", `aria-current` while shown); the header row takes the current look then.
- The scope is in the URL (`?domain=`), so reload and Back/Forward work; folders, Unread, search, opened threads and
  open-next (TASK-035-1) keep it; a mailbox in the URL wins; a domain the user has no mailbox in falls back to All inboxes.
- Folder counts and the list header's unread count are the group's sum; the header shows the group's squares, the
  domain, "N nabiralnikov" and "Vsi nabiralniki". Rows show their mailbox chip, as in All inboxes.
- Empty Trash in the group: its own confirm title, `{ domain }`, the group's rows go at once.
- Reply uses the thread's mailbox (as in All inboxes). Decision: a new message from the group view starts from the
  default identity, as in All inboxes (the group has no single sender).
- Both locales.

## Decisions (agent)
- `domain=` rather than `mailboxIds=` (ADR-049): the group is a domain; the URL stays short; no rule for partly foreign
  id lists.
- 404, not an empty list, for a domain without the caller's mailboxes (as a foreign `mailboxId`).
- No count endpoint: the client sums per-mailbox folder counts it already loads.
- Choosing the group view does not expand or collapse the group.

## Must not touch
`apps/worker`, `packages/db` (no migration), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Integration (`domain-scope.int.test.ts`): bob has a mailbox in alice's domain; alice's group lists only hers (any
  case), views and `unread` inside, a limit-1 keyset walk, a domain only bob has and an unknown one → 404 without his
  ids, partial domains 404, validation 400; search inside the group, 404 and 400; Empty Trash empties only alice's group.
- Unit: `mailboxesInDomain`, `sumViewCounts`, `listHref` with `domain`, `emptiedTrash` with a group, fake api scope.
- E2E (`domain-view.spec.ts`, desktop + mobile): group link → URL, api query, header, chips, `aria-current`, sums;
  chevron only toggles; folders, reload, Back/Forward; Unread and search; reply from the thread's mailbox; Empty Trash;
  unknown domain; keyboard and tooltips; English. `mailbox-groups.spec.ts` and `mailboxes.spec.ts` updated.
- Screenshots desktop + mobile, light + dark (`docs/tasks/TASK-035/*-group-*.png`); design-review skill.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int &&
pnpm test:e2e` pass; feedback in `TASK-035.feedback.md`.
