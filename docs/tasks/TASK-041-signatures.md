# TASK-041 — Email signatures per mailbox
Depends on: TASK-018 (composer, `signatureHtml` per identity planned), TASK-018d (forward made by the api), TASK-037
(sender name in the mailbox "⋯" menu), TASK-038 (signature swap on "Od")
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-025, ADR-030, ADR-050, ADR-054, ADR-067),
docs/tasks/TASK-018-composer.md, docs/tasks/TASK-037-sender-name.md, `packages/mail-html/src/sanitize.ts`,
`apps/api/src/account/`, `apps/api/src/drafts/drafts.service.ts`, `apps/web/app/_components/{Composer,RichEditor,MailboxDialog,MailboxMenu}.tsx`

## Goal
Owner, 2026-12-01: "potrebujemo da lahko dodamo podpis, ki se potem prikaže pri pošiljanju emaila". After this task the
user sets a signature per mailbox next to the sender name; the composer inserts it in new messages, replies and
forwards; the sent message carries it in both the HTML and the text/plain part.

## Scope
### 1. Storage and API (migration 0040, ADR-067)
- `mailboxes.signature_html` (null = none, ≤ 10 240 UTF-8 bytes), `signature_on_new`, `signature_on_reply` (default true).
- `GET /api/v1/mailboxes/:id/signature` → `{ html, onNew, onReply }`; `PUT` with `{ html: string | null, onNew?, onReply? }`
  → the stored, cleaned version. Only the caller's own mailboxes that are not being removed (404). Blank = null.
  Over the limit after cleaning: 400 `html`/`too_large`. Audit `mailbox.signature_updated`, change record `mailbox`.
- One service (`SignaturesService`, exported by `AccountModule`) so TASK-042 (MCP) sets signatures with the same rules.
- `GET /identities` carries `signatureHtml`, `signatureOnNew`, `signatureOnReply`.
- `POST /messages/:id/forward`: the draft starts with `<p></p>` + the mailbox's signature when `signature_on_reply`, and
  its text with the signature's readable text.

### 2. Cleaning (`@dt-mail/mail-html` `sanitizeSignatureHtml`, `signatureText`)
- The existing mail allow-list first, then only what the composer's editor holds: paragraphs, line breaks, bold, italic,
  underline, lists, links `https:`/`mailto:`, images `https:` with alt and a numeric size. No scripts, `style`, `class`,
  `data:`/`http:`/`cid:` images.

### 3. Settings UI
- "⋯" → "Podpis" (after "Ime pošiljatelja") opens a dialog: TipTap editor (composer schema) with bold, italic, underline,
  link (https/mailto), image by https address with a description, clear; switches "Dodaj v nova sporočila" and "Dodaj v
  odgovore in posredovana sporočila"; a preview; save; size checked before the request. Empty = no signature.

### 4. Composer
- Insert below the typing line, above the quoted history: new (option new), reply, reply all, a message's own reply,
  forward (option replies/forwards). "Od" swaps it while unedited (by the option for the kind of message), also in a
  forward the api just made. A reopened draft is never changed.
- The editor keeps `https:` images (own inline node; no new package).
- text/plain: TipTap's text rule plus a link's address after its text (when different) and an image's alt text.

### 5. i18n sl/en; docs (api, accounts, database, web), ADR-067.

## Decisions already made (do not re-decide)
- Per mailbox, set next to the sender name; Outlook-like defaults (both options on).
- Server-side cleaning with the existing allow-list; 10 KB limit; images by https URL.
- Migration 0040 (0039 reserved for another stream), ADR-067 (066 reserved).

## Tests
- Unit (mail-html): kept and dropped markup, images and links by scheme, blank input, idempotency, bytes; `signatureText`.
- Unit (web): `signatureFor`, `signatureHead` (incl. the trailing empty paragraph after a quote), `imageSource`,
  `signatureLink`, `plainText` (links, images, line breaks, TipTap's block rule).
- Integration (api): defaults; PUT cleans and returns the stored version; options kept when left out; blank/null clears;
  exact limit 10 240 bytes stored, 10 241 refused (multi-byte counted in bytes), 50 001 characters refused; validation;
  another user's / removed / unknown mailbox 404 and unchanged; the service without HTTP; identities; forward with and
  without the reply option. Deliberate break: ownership filter removed → the scoping tests fail.
- E2E (mock api, desktop + mobile): set a signature from the menu (bold, link http refused / https taken, image http and
  data: refused / https taken, options, preview, save, reopen); too large (client and api); clear; new message, reply,
  reply all, a message's own reply, forward (and its "Od" swap with link + image and the text part), "Od" in a reply,
  options per mailbox, a reopened draft.
- E2E (stack): set alice's signature with a link and an https image, send; Mailpit's HTML and text parts contain it
  below the text.
- Screenshots: `docs/tasks/TASK-041/` (settings dialog, composer new/reply/forward; desktop + phone, light + dark).

## Must not touch
The worker's send path (it sends what the draft holds), sign-in, other mailbox actions.

## Allowed dependencies
None new.

## Acceptance criteria
- The user sets a signature for a mailbox; a new message, a reply and a forward from that mailbox start with it below
  the typing line and above the quote; Mailpit shows it in the HTML and text parts of the sent message.
- Scripts, styles, data:/http: images and non-https links never reach storage; > 10 KB is refused; another user's
  mailbox is 404.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, web e2e, stack e2e pass.
