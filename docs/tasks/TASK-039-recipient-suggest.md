# TASK-039 — Recipient suggestions
Depends on: TASK-018 (composer, recipient chips), TASK-019/012c (send, Sent copy), TASK-020 (version-column indexing pattern,
`dt_search`), TASK-033 (mailbox scope), TASK-035-2 (`scopeOf`)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-043, ADR-052), docs/tasks/TASK-018.feedback.md,
docs/tasks/TASK-020.feedback.md, docs/tasks/TASK-035.feedback.md, `apps/web/app/_components/RecipientField.tsx`

## Goal
Owner feedback on prod (2026-11-30): while typing a recipient nothing is suggested. After this task Za, Kp and Skp suggest
addresses the user has sent to or received mail from, across all their mailboxes, and a recipient just sent to is suggested
at once.

## Scope
### 1. Data (migration 0031, ADR-052)
- Derived table `contacts` per (mailbox, address): name, `name_key`, `sent_count`, `received_count`, `last_sent_at`,
  `last_seen_at`; `messages.contacts_version` (0 = not counted). Chosen over a query on demand (ADR-052).
- Worker `indexContacts` in the sync cycle: To/Cc/Bcc of Sent-folder messages = sent; From of other mail = received; drafts and
  mail only in Drafts/Trash/Junk count nothing. Newest first, 500 per transaction, up to 20 per cycle. Same step = resumable
  backfill; never counts a message twice. Logs counts only.
- A completed send counts its recipients when the outbox row becomes `sent` (`recordSendContacts`); the Sent copy is matched by
  Message-ID so it is not counted again.
- Ranking (`@dt-mail/core` `rankContact`): sent-to people first, then people who only wrote; inside a tier count × 0.5^(days/90)
  (floor 0.02). A reply is a send, so people replied to are in the first tier. Excluded: the user's own addresses, automated
  senders (`AUTOMATED_LOCAL_PARTS`, one list in core) unless the user sent to them.
### 2. API `GET /api/v1/contacts/suggest?q=&limit=`
- `q` 1–200, `limit` 1–20 (default 8). Start of the address or of any word of the name; case- and accent-insensitive
  (`zan` finds `Žan`). Merges the caller's mailboxes; a mailbox being removed is out. `{ items: [{ address, name }] }`,
  `no-store`. Scoped by tenant, user and own mailbox ids; `q` and results never logged. OpenAPI + regenerated api-client.
### 3. Web
- Za/Kp/Skp: list after 1 character, 120 ms debounce; each row name + address; ↑/↓, Enter/Tab, Escape, click; pasted lists still
  chips; recipients already in To, Cc or Bcc hidden. Escape closes the list, not the composer; handled keys stop propagating.
  Combobox ARIA with `aria-activedescendant`; sl and en.
- Decision: nothing is highlighted until an arrow key; Enter then commits what was typed. Tab with nothing highlighted and a
  half-typed (not valid) entry adds the first suggestion.

## Must not touch
Thread list, search and actions endpoints, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: ranking, decay, tiers, ties; automated-address list; `contactKey`; web `suggest.ts` (query, limit, hiding, arrows).
- Integration (worker): counts per direction, Sent+Inbox once, skipped folders and bad addresses, newest name, resumable
  batches, mailbox isolation, cascade, send counts at once and Sent copy not double-counted in both orders, logs without text.
- Integration (api): other user's and other tenant's contacts never appear (several queries), accent and word-start matching,
  LIKE characters, merge over mailboxes, ranking, own/automated filtering, limits and validation, removing mailbox, no logging.
- Load: `pnpm test:load:contacts`: p95 < 50 ms per query shape on 50k messages (API), backfill speed (worker).
- E2E (`recipient-suggest.spec.ts`, desktop + mobile): typing, debounce, arrows, Enter/Tab/Escape/click, chips, hidden
  recipients across fields, paste, failure, stale answer, layout, English. Existing specs use `combobox` for Za.
- Design review of the dropdown: `docs/tasks/TASK-039/design-review.md`, screenshots in the same folder.

## Acceptance criteria
- Typing one character in Za shows suggestions; a freshly sent recipient is among them without a backfill.
- User B's contacts never appear for user A. p95 < 50 ms (feedback).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e` pass.
