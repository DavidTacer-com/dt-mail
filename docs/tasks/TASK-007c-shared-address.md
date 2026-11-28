# TASK-007c — Shared addresses: sign-in always works
Depends on: TASK-007b
Read first: docs/03-DECISIONS.md (ADR-012, ADR-035), docs/technical/accounts.md, TASK-007b feedback (security finding 3).

## Goal
Owner, 2026-11-28 (relayed by the coordinator): sign-in always works. A user who signs in with an address and password
gets in — their own account, that address as primary — even if the address is already attached as a further mailbox
to another DT Mail user; that user keeps the attachment (both know the password).

## Scope
- Allow the same address as one user's primary and other users' further mailbox (and several users' further
  mailboxes): migration 0021, one primary per address per tenant.
- Sign-in considers only primary mailboxes; `POST /mailboxes` drops the "address belongs to another account" refusal
  (still no oracle).
- Worker: two mailbox rows for the same IMAP account (two leases, two connections) — verify and note.
- Authz / data separation tests between the two users. ADR-037.

## Tests
- Integration (api): primary + two further attachments of one address in three accounts; separate credentials,
  folders, PATCH 404s; owner signs in to own account afterwards; owner's first sign-in after someone attached the
  address creates the owner's account; sign-in with an own further mailbox's address creates a separate account.
- Integration (worker): two rows on one Dovecot login both owned and synced with their own messages.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, prod, servers, secrets.

## Allowed dependencies
None new.

## Acceptance criteria
- Behaviour above, tested; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int` green;
  docs and ADR-037 written.
