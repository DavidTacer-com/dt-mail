# TASK-041b — HTML signatures
Depends on: TASK-041 (signatures, ADR-067), TASK-042-4 (MCP signature tools, drafts carry the signature)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-025, ADR-028, ADR-067, ADR-068, ADR-070),
docs/tasks/TASK-041-signatures.md, TASK-041.feedback.md, `packages/mail-html/src/{signature,sanitize}.ts`,
`apps/api/src/account/signatures.service.ts`, `apps/api/src/mail-tools/drafts.ts`, `apps/api/src/mcp/tools.ts`,
`apps/web/app/_components/{MailboxDialog,SignatureEditor,RichEditor,Composer,MailFrame}.tsx`, `apps/web/app/_lib/{compose,editor-schema,plain-text}.ts`

## Goal
Owner, 2026-12-02: "podpis mora imeti opcijo da daš HTML kodo". The user pastes the HTML code of a designed signature
(tables, inline styles, colours, fonts, a logo, social icons, links); it is cleaned on the server, previewed as mail is
shown, inserted by the composer as one block and sent with its layout intact, with a readable text/plain version.

## Scope
### 1. Settings
- The signature dialog gets "Način": "Urejevalnik" (default) or "HTML koda": a code textarea, a live preview (the api's
  cleaning, in the sandboxed mail frame) and a note on what was removed.

### 2. Cleaning (`@dt-mail/mail-html`)
- `sanitizeHtmlSignature`: tables (`table`/`thead`/`tbody`/`tfoot`/`tr`/`td`/`th` with checked `width`, `height`,
  `align`, `valign`, `cellpadding`, `cellspacing`, `border`, `bgcolor`, `colspan`, `rowspan`), `div`/`span`/`p`/`br`/`hr`,
  headings, inline formatting, `font`; `style` with a CSS property allow-list (colours, `font-*`, `text-*`, `line-height`,
  margins, paddings, borders, sizes, `vertical-align`, `display` as a box type); links `https:`/`mailto:`/`tel:`; images
  `https:` only (`width`, `height`, `alt`, `style`). Dropped: scripts, event handlers, forms, frames, objects, `<style>`,
  `<link>`, `url()`, `expression()`, `position`, `data:`/`http:` images, `javascript:`, classes, ids, hidden elements.
- Limit 32 768 bytes after cleaning (simple stays 10 240), reason in ADR-070. The report of what was removed.
- `signatureBlock`, `signatureText` (tables), limits: dependency-free `@dt-mail/mail-html/signature-shared`.

### 3. Composer
- An HTML signature is one non-editable atom node (`htmlSignature`) holding the cleaned HTML, shown in a sandboxed frame;
  Delete/Backspace or × removes it; "Od" swaps it as today. Body form `<div data-dt-signature="html">…</div>`, kept by
  the draft sanitiser for the user's own HTML only. Sent mail carries the HTML; text/plain gets `signatureText`. A
  reopened draft keeps its block (no second insert).

### 4. API, MCP, assistant
- `mailboxes.signature_mode` (migration 0043); `PUT` takes `mode` (left out = stored); identities carry `signatureMode`;
  `POST /mailboxes/:id/signature/preview`. MCP `set_signature` takes `mode`, `get_signature` returns it; MCP
  `create_draft`/`update_draft`, the assistant's `prepare_draft` and api forwards insert the marked block.

## Decisions already made (do not re-decide)
- Migration 0043, ADR-070 (amends ADR-067). The simple editor stays the default.

## Tests
- Unit (mail-html): real-world samples (generator table, Outlook, Gmail; synthetic names), XSS corpus, report, limits,
  `signatureBlock`, `signatureText` of tables. Unit (web): `signatureFor`, the node's parse rule, `unmarkPasted`,
  `plainText` of the block, `settled` after a block, `removedNames`.
- Integration: PUT/GET with mode, mode left out stays, limits (32 768 / 32 769, simple 10 240, padded input, DB check),
  preview (no store, report, 404, validation), identities, forward; MCP `set_signature`/`get_signature` with HTML,
  `create_draft` carries the block; assistant `prepare_draft` with an HTML signature.
- E2E (mock api, desktop + mobile): settings HTML mode with preview and removed note, save, reopen; too large; mode
  switching; composer insertion, "Od" swap, × and Backspace removal, reply placement, reopened draft, paste.
- E2E (stack): Mailpit receives a table-based styled signature intact in HTML and readable in text/plain.
- Screenshots `docs/tasks/TASK-041b/`: settings HTML mode + preview, composer with an HTML signature; desktop + phone,
  light + dark.

## Must not touch
The worker's send path, the simple editor's rules (ADR-067), received-mail sanitising output (`BODY_VERSION`).

## Allowed dependencies
None new.

## Acceptance criteria
- A pasted designed signature is previewed, saved, inserted as one block and arrives in Mailpit with its table and styles;
  its text/plain part is readable.
- Nothing from the XSS corpus survives; > 32 KB after cleaning is refused; another user's mailbox is 404.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, web e2e, stack e2e pass.
