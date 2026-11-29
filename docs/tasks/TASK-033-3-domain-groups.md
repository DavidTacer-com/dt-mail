# TASK-033-3 — Mailboxes grouped by domain in the sidebar
Depends on: TASK-033-1/2 (switcher, All inboxes, add-mailbox dialog, new password), TASK-034 (`Tooltip`)
Read first: docs/technical/web.md §Multiple mailboxes; docs/design/DESIGN.md §Components; `TASK-033-multi-mailbox.md`,
`TASK-033.feedback.md`, `TASK-034-quick-actions-unread.md`; ADR-026, ADR-041

## Why (Owner, on prod, 2026-11-29)
He will have 5–6 domains with several mailboxes each. The "Nabiralniki" section is one flat list, which gets long, and
long addresses are truncated.

## Scope
1. **Grouping.** Mailboxes are grouped by the domain after the last `@`, case-insensitive (shown lower-cased). Each
   group has a header with the domain and the sum of its mailboxes' inbox unread counts.
2. **Order rule.** "Vsi nabiralniki" stays first (when there is more than one mailbox). Then the groups:
   1. the group of the primary mailbox (`isPrimary`, the address the user signs in with);
   2. the other domains alphabetically (plain code-point order of the lower-cased domain).
   Inside a group, mailboxes are sorted alphabetically by address, case-insensitive; equal addresses are ordered by id,
   so the order is stable. "Dodaj nabiralnik" stays last. Marker colours keep being assigned in the api's order, so
   grouping does not change a mailbox's colour.
3. **Expand/collapse.** Each header is a `button` with `aria-expanded` and `aria-controls` and a chevron (down when open,
   right when closed). Enter and Space toggle it. Rows of a collapsed group are `hidden`, so Tab skips them. The default
   is expanded. The state is kept per user on this device: localStorage `dt.mailboxGroups.<userId>` holds short hashes
   (FNV-1a) of the collapsed domains, not the domains themselves. Every access is in try/catch, and blocked storage only
   forgets the choice. The desktop sidebar and the phone drawer share one store.
4. **Collapsed group.** Its unread sum stays visible. When the current mailbox is in a collapsed group, the header takes
   the current look (selected fill + ink bar) and gets screen-reader text "Izbrani nabiralnik je v tej skupini".
5. **Rows inside a group** show only the local part. The full address is in the `Tooltip` (with the display name when
   there is one) and in the accessible name (screen-reader text), so the link is still named "<address> <n> neprebrana".
6. Colours, "Sinhronizacija …", "Potrebno je novo geslo" and "Vnesi novo geslo" work inside groups unchanged. The same
   behaviour applies in the mobile drawer. Both locales.

## Decisions (made with the design reviewer, round 1, accepted)
- **Single-mailbox domain → a plain row** with the full address and no header. A header over one row adds a line and a
  click and gives nothing back. It is ordered among the groups by its domain, using the same rule.
- **Local part inside a group.** The domain is in the header right above it, so names no longer truncate. The tooltip
  and the accessible name carry the full address. The list header still shows the full address once a mailbox is
  chosen.
- **The header is only a toggle**, not a scope. Choosing a whole domain would be a new API scope; that is not in this
  task.
- No ADR: this is UI only, and the order rule is written here. No migration and no API change.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, the row's menu (stream C8 adds "Odstrani nabiralnik"
there), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: `groupByDomain` (primary first, alphabetical, case-insensitive grouping and sort, primary group of one, no
  primary, stable ties, empty, input not mutated), `domainOf`/`localPartOf` (last `@`); `mailbox-groups.ts` storage
  (empty or invalid value, per user, hashes only, storage that throws) and the toggle.
- E2E `mailbox-groups.spec.ts` (desktop + mobile, mocked api, 15 mailboxes over 6 example domains): order and visible
  names, unread sums, collapse persists across reload, blocked storage, switching a mailbox inside a group and the
  collapsed current header, keyboard (Tab, Enter, Space), tooltip, states inside a group. `mailboxes.spec.ts` updated
  for the grouped order.
- Screenshots desktop + mobile, light + dark (`docs/tasks/TASK-033-3/`); design-review skill.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e` pass; feedback in
`TASK-033-3.feedback.md`.
