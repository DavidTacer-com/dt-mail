# TASK-037 — Sender name per mailbox
Depends on: TASK-033-2 (mailbox dialogs), TASK-023-2 (mailbox row menu "⋯"), TASK-018 (composer), TASK-019-2 (SMTP send)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-030, ADR-046, ADR-050), docs/tasks/TASK-033.feedback.md,
docs/tasks/TASK-018.feedback.md, `apps/api/src/account/{account.dto,mailboxes.service}.ts`, `apps/worker/src/jobs/send.ts`,
`packages/mime/src/build.ts`, `apps/web/app/_components/{MailboxMenu,MailboxDialog,Composer}.tsx`

## Goal
Owner feedback 2026-11-29: recipients see only "david" as the sender, because `mailboxes.display_name` is empty and
nothing in the app lets him set it. After this task he sets a sender name per mailbox ("David Tacer", "PetPrep") from
the mailbox row's "⋯" menu, the composer shows it, and every message goes out as `"Name" <address>`.

## Scope
### 1. Sender name in the "⋯" menu (web + api)
- `MailboxMenu`: a first entry "Ime pošiljatelja" / "Sender name" for every mailbox (primary too), above Remove.
- `MailboxDialog` gets a third kind `{ kind: "name", mailbox }`: one text field (max 200, the DTO limit), prefilled with
  the current name, a hint that an empty field means recipients see only the address. Save = `PATCH
  /api/v1/mailboxes/:id { displayName }` with the trimmed value, or `null` when empty. Toast on success, the error line
  on failure (validation → "control characters" message on the field).
- API: `displayName` in `UpdateMailboxDto` and `AddMailboxDto` rejects control characters (`\p{Cc}`: CR, LF, TAB, NUL,
  DEL, C1) and the Unicode line/paragraph separators: 400 `validation_failed`, `{ field: "displayName", issue:
  "single_line" }`. Trim and empty → null stay as they are.
- Both locales (sl, en).

### 2. Composer "Od" shows the name
- One helper `senderLabel(identity)` = `Name <address>` or the address alone; used for the single identity line and
  for every option of the From dropdown.

### 3. Subject divider
- The "Zadeva" row gets `border-b border-line` like Od/Za, so it reads as a field and not as the body (light + dark).

### 4. Default name from Sent (worker + migration 0030)
- Migration `0030_display_name_seed`: `mailboxes.display_name_seeded_at timestamptz` (expand-only). Existing rows with
  a name are marked seeded; rows without one get the seed once (this includes the Owner's existing mailboxes).
- Worker, at the end of each sync cycle while `display_name is null and display_name_seeded_at is null`: once the
  Sent folder (`special_use = 'sent'`) has stored its first newest-first batch (`initial_sync_floor is not null`), take
  the From name of the newest message there (by `sent_at`) whose From address is the mailbox's own (case-insensitive).
  A name that is empty after trimming, longer than 200 or has control characters counts as none. One conditional update
  sets `display_name` (when found) and `display_name_seeded_at = now()`, only `where display_name is null and
  display_name_seeded_at is null`. No Sent folder after discovery, or an empty one: marked seeded without a name.
- API: every `displayName` the user sends (add or PATCH, also `null`) sets `display_name_seeded_at`, so the worker
  never overwrites or refills a name the user chose or cleared.

### 5. Encoding
- The From name goes through `@dt-mail/mime` (nodemailer MailComposer): RFC 2047 encoded-word for non-ASCII names
  ("Tacer Šimić"). A worker test asserts the raw header and the decoded name.

## Decisions already made (do not re-decide)
- Name per mailbox, not per account; stored in `mailboxes.display_name` (exists, ≤ 200 chars by a check).
- Empty = no name; the header is the bare address.
- The seed runs once per mailbox and never overwrites (ADR-050).

## Tests
- Unit (api): DTO validation for CR, LF, TAB, NUL, U+2028, 200/201 chars.
- Integration (api): PATCH with "A\r\nBcc: x" → 400 `single_line`, row unchanged; PATCH sets `display_name_seeded_at`.
- Unit (mime): non-ASCII From name encoded as `=?UTF-8?…?=` and decoded back by mailparser.
- Integration (worker): seed from the newest own message in Sent; not with a foreign From; never over a set or cleared
  name; once only; no Sent → seeded without name. Send job: `From: "Tacer Šimić" <…>` encoded in the raw message.
- E2E (mock api): menu → dialog → save → composer shows `Name <address>`; empty clears it.
- E2E (stack): set the name, send, Mailpit shows `Name <address>`.
- Screenshots light + dark: menu, dialog, composer in `docs/tasks/TASK-037/`.

## Must not touch
Other mailbox actions, the sign-in flow, the send pipeline beyond the From name.

## Allowed dependencies
None new.

## Acceptance criteria
- From the "⋯" menu the user sets "Tacer Šimić" for a mailbox; a sent message shows `Tacer Šimić <address>` in Mailpit.
- Clearing the field sends the bare address. CR/LF in the name is refused by the api.
- Composer shows the name in Od and in its dropdown; Zadeva has a divider in both themes.
- A new mailbox gets the name from its newest own Sent message once; a name the user set or cleared stays.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, web e2e, stack e2e pass.
