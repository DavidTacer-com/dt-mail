# TASK-036 — Switch the primary (sign-in) mailbox
Depends on: TASK-007 (sign-in), TASK-007b/007c (further mailboxes, ADR-035, ADR-037), TASK-023-2 (removal, ADR-046),
TASK-023-3 (paused purge, ADR-048), TASK-033-2 (mailbox dialogs), TASK-037 (the "⋯" menu)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-012, ADR-035, ADR-037, ADR-046, ADR-048, ADR-052),
`apps/api/src/auth/sign-in.service.ts`, `apps/api/src/account/mailboxes.service.ts`, `packages/db/src/mailbox-purge.ts`,
`apps/worker/src/maintenance/purge.ts`, `apps/web/app/_components/MailboxMenu.tsx`, `MailboxDialog.tsx`, `Sidebar.tsx`

## Goal
The Owner makes one of the account's further mailboxes its primary address: the address shown in the sidebar footer,
the default sender, the first domain group. Afterwards both the new and the old primary address sign in to this same
account (Owner decision 2026-11-29, option B): nobody lands in an empty new account.

## Scope
### 1. Data model (migration `0031_sign_in_identities`, expand-only; ADR-052)
- `mailboxes.sign_in boolean not null default false`: the row is a **sign-in identity** of its account. Several per
  account. Backfill: `sign_in = is_primary` (every current primary).
- `is_primary` stays the single display/default mailbox and mirrors `users.primary_mailbox_id` (ADR-037).
- Unique `mailboxes_tenant_sign_in_address (tenant_id, lower(address)) where sign_in`: a sign-in address belongs to
  exactly one account per tenant. Further (non-sign-in) attachments of the same address in other accounts stay allowed
  (ADR-037). The old `mailboxes_tenant_primary_address` stays (implied now; dropped in a later contract step).
- Unique `mailboxes_user_primary (user_id) where is_primary`: one primary per account.
- Checks: `not is_primary or sign_in`; `not (sign_in and manual)` (sign-in never uses manual servers, ADR-035).
- Trigger `mailboxes_primary_signs_in` (before insert or update of `is_primary`): a primary row is always a sign-in
  identity. Keeps the check true for rows written by code that does not know `sign_in` (a rollback to the previous
  image, test helpers).

### 2. Sign-in (`sign-in.service.ts`)
- The address's sign-in row is the one with `sign_in` (any of the account's identities), user active, same server
  profile as the address resolves to. No longer `is_primary` + `primary_mailbox_id`.
- Entering through a non-primary identity replaces that mailbox's credential and resumes it, as for the primary today.
- A 23505 on either sign-in index answers like a wrong password (never a 500 that names the address).

### 3. Switch: `POST /api/v1/mailboxes/:id/primary` `{ password }` → 200 `MailboxDto`
In this order:
1. Own row, not `removing` → else 404. Already primary → 409 `id`/`already_primary`. Manual server → 409
   `id`/`not_sign_in_server`. No password tested yet, nothing counted.
2. Limiter: sign-in's rows (address, IP /64) plus the user key, as `PATCH /mailboxes/:id` (ADR-035).
3. The address must resolve to the mailbox's own server profile (else 409 `not_sign_in_server`, the attempt given
   back): otherwise sign-in with it would not reach this mailbox. DNS failure → 503.
4. IMAP login with the stored login name and the typed password, like sign-in (no SMTP). Refused → 400
   `password`/`invalid_credentials` (counted). Unreachable → 503 (given back).
5. One transaction: sign-in's advisory lock on the address; the user row `for update` (serialises switches of one
   account); the target re-read `for update` (gone → 404; already primary meanwhile → 200, idempotent). Another
   account's sign-in row for the address → 409 `id`/`sign_in_taken` (the unique index is the last word: same answer).
   Then: credential replaced with the typed password, status `active`, pause cleared (as sign-in); old primary
   `is_primary = false` (keeps `sign_in`); target `is_primary = true, sign_in = true`; `users.primary_mailbox_id`;
   audit `user.primary_mailbox_changed` (target `mailbox:<id>`); `changes` `mailbox`/`upsert` for both rows.
- The checks after the password: whether another account signs in with an address is only told to someone who has
  just proven its password (no oracle, ADR-037).
- Sessions and devices are not touched.

### 4. Removal and purge guards
- `DELETE /mailboxes/:id`: the primary → 409 `primary_mailbox` (unchanged). A non-primary sign-in identity (an old
  primary) can be removed: the same transaction sets `sign_in = false`, so the address stops signing in at once (a
  later sign-in with it creates a new account, ADR-037). Audit `mailbox.removed` as before.
- `purgeMailboxData` refuses to delete a row with `is_primary` or `sign_in`; with `keepMailbox` it skips a sign-in
  identity (returns null). `purgePausedMailboxes` selects only `not sign_in`: an old primary's cache is never purged.

### 5. API shape
- `MailboxDto` gains `signIn: boolean` (sign-in identity) and `manual: boolean`. OpenAPI and the generated client
  are regenerated (`api:check`).
- `GET /me` is unchanged: `user.email` is the primary's address.

### 6. Web
- "⋯" of a further mailbox that is not on a manual server: "Nastavi kot glavni naslov" (between "Ime pošiljatelja"
  and "Odstrani nabiralnik").
- Dialog (`MailboxDialog` kind `primary`): title "Glavni naslov", the mailbox with its marker, what changes (sidebar,
  default sender, first group) and that the current primary still signs in to this account; the mailbox's password
  field; "Nastavi kot glavni" / "Prekliči". Errors: wrong password on the field; `sign_in_taken` "S tem naslovom se že
  prijavlja drug račun DT Mail."; `not_sign_in_server`; rate limit; unreachable server; gone.
- Success: toast "<address> je zdaj glavni naslov."; `mailboxes`, `me`, `identities` refetched: the footer shows the new
  primary, its domain group moves first (existing `groupByDomain`), the composer's default sender follows.
- Removing a non-primary sign-in identity: the confirm text adds "S tem naslovom se potem ne boste več mogli prijaviti
  v ta račun."
- Fake api and e2e mock support the endpoint.

## Decisions already made (do not re-decide)
- Owner 2026-11-29, option B: the old primary keeps signing in to this account.
- ADR-037: another account may attach the same address as a further mailbox; sign-in always works for an address
  that no account uses for sign-in.

## Tests
- Integration (api, real Postgres + Dovecot):
  - switch, then sign-in with the new address enters the same user id; sign-in with the old address too;
  - `GET /me` email and `GET /mailboxes` `isPrimary`/`signIn` follow; an existing session still works;
  - wrong password → 400, nothing changed; already primary / manual → 409 without a login attempt;
  - another account's sign-in address → 409 `sign_in_taken`, both accounts unchanged;
  - another account's further mailbox with the same address: the switch succeeds, that row is unchanged;
  - removal: the primary refused; the old primary removable, then its address no longer enters this account;
  - concurrency: two switches of one account at once (one primary, markers in step); two accounts switching to one
    address at once (one wins, the other 409).
- db: migration backfill, trigger, checks; `purgeMailboxData` refuses / skips a sign-in identity.
- Worker: `purgePausedMailboxes` never purges a paused old primary.
- Web unit: outcome mapping; e2e (desktop + phone): menu → dialog → wrong password → success, footer and group order.
- Design review of the dialog (design-review skill), desktop and mobile, both themes.

## Must not touch
Sessions, devices, tokens; IMAP servers; other accounts' rows.

## Allowed dependencies
None new.

## Acceptance criteria
- After the switch the footer shows the new address and its domain group is first; both addresses sign in to the same
  account.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check`, `pnpm test:int`, e2e for the new spec
  pass; proof in `TASK-036.feedback.md`.
