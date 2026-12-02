# TASK-041 feedback — Email signatures
Status: DONE (pending CI on the PR)

## Models used (part — tier — subagent yes/no)
- Plan, api, sanitiser, web, tests, docs — high — no (one lead session, stream C26).

## Pipeline
Local runs only so far; CI duration is recorded on the PR.

## What I implemented
- **Storage** (migration `0040_signatures`, expand-only): `mailboxes.signature_html` (≤ 10 240 bytes, check),
  `signature_on_new`, `signature_on_reply` (default true).
- **Cleaning** (`@dt-mail/mail-html`): `sanitizeSignatureHtml` — the existing mail allow-list, then narrowed to the
  composer's schema (p, br, strong/em/u, lists, links https/mailto, images https with alt and numeric size; no style,
  class, scripts, data:/http:/cid: images); `signatureText` — the readable text version; `SIGNATURE_MAX_BYTES`.
- **API**: `SignaturesService` (own mailboxes only, clean, size, blank = none, audit, `mailbox` change record; exported
  by `AccountModule` for TASK-042), `GET`/`PUT /mailboxes/:id/signature`, identities carry `signatureHtml`,
  `signatureOnNew`, `signatureOnReply`; a forward draft starts with `<p></p>` + signature (HTML and text) when the reply
  option is on. OpenAPI and client regenerated.
- **Web**: "⋯" → "Podpis" dialog (`SignatureForm`, `SignatureEditor`: TipTap with the composer schema, bold, italic,
  underline, https/mailto link, https image with description, two switches, preview, size check before the request);
  composer inserts by option (new vs reply/reply all/own reply/forward), a fresh forward can swap on "Od", reopened
  drafts are untouched; the editor keeps https images (own `image` node, no new package); text/plain via `plainText`
  (links keep their address, images their alt).
- **Bug found and fixed on the way** (TASK-038 code): the "Od" swap in a reply depended on timing. TipTap's
  trailing-node plugin appends `<p></p>` after a closing quote with the first transaction after start, sometimes after
  the start was recorded; the recorded tail then no longer matched and the signature was treated as edited (seen as a
  2-in-3 failure of an e2e test). `signatureHead` ignores empty paragraphs after a quote tail.
- i18n sl/en; docs: api.md, accounts.md, database.md, web.md; ADR-067; this task's spec.

## Files changed (path — why)
- `packages/mail-html/src/signature.ts` (+ test) — cleaning, text version, limit.
- `packages/db/src/migrations/0040_signatures.ts`, `migrations/index.ts`, `schema.ts` — columns.
- `apps/api/src/account/signatures.service.ts` (+ `signatures.int.test.ts`), `mailboxes.controller.ts`, `account.dto.ts`,
  `account.module.ts`, `account.controller.ts` — endpoints, identities.
- `apps/api/src/drafts/drafts.service.ts` — forward starts with the signature.
- `apps/api/src/account/{account,mailboxes}.int.test.ts` — identity shape.
- `packages/api-client/{openapi.json,src/schema.ts}` — generated.
- `apps/web/app/_lib/editor-schema.ts` (moved out of `RichEditor.tsx`, + image node), `plain-text.ts`, `signature.ts`,
  `signature.test.ts`, `compose.ts` (`signatureFor`, `signatureHead`, `settled`, `imageSource`, `signatureLink`),
  `compose-store.ts` (`fresh`), `api/{types,live,fake,fixtures}.ts`.
- `apps/web/app/_components/{Composer,RichEditor,SignatureEditor,MailboxDialog,MailboxMenu,MessageCard}.tsx`, `globals.css`.
- `apps/web/e2e/signature.spec.ts`, `mock-api.ts`, `remove-mailbox.spec.ts` (menu has one more entry),
  `apps/web/e2e-stack/beta.spec.ts`.
- `packages/i18n/src/{sl,en}.json`.

## Deviations from the task (and why)
- The settings live in the mailbox "⋯" menu as their own entry and dialog ("Podpis", after "Ime pošiljatelja"), not
  inside the sender-name dialog: a rich editor, two switches and a preview do not fit a one-field dialog.
- Images by https only (no upload, no inline `cid:`), as briefed; uploading is left for later (ADR-067).
- Paths other than the web composer must insert the signature themselves (the worker sends the draft as written).
- The editor now keeps https images pasted into any message body (it dropped all images before). Recorded in ADR-067.
- Migration 0040 with 0039 reserved: migrations apply in name order, so 0039 must land on `dev` first (or before any
  environment applies 0040). Noted in the PR.

## New dependencies
None (`@tiptap/extension-image` deliberately not added; a 20-line node instead).

## How to verify
- `pnpm test` — mail-html signature tests, web `signature.test.ts`.
- `pnpm test:int apps/api/src/account/signatures.int.test.ts`.
- `pnpm --filter @dt-mail/web test:e2e e2e/signature.spec.ts`.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack` — "signature from the mailbox menu: Mailpit gets it …".
- Manually: "⋯" on a mailbox → Podpis → write, add a link and an https image → Shrani podpis → Novo sporočilo / Odgovori
  / Posreduj show it under the typing line, above the quote.

## Test results (real outputs, this session)
- `pnpm lint` exit 0; `pnpm typecheck` Done in every package.
- `pnpm test`: `Test Files 80 passed (80)`, `Tests 977 passed (977)`.
- `pnpm test:int` (full, run while the full e2e suite was also running): `Test Files 1 failed | 70 passed (71)`,
  `Tests 2 failed | 682 passed (684)` — the two failures were `assign.int.test.ts` "no deadlock … concurrent envelope
  batch" (20 s timeout) and "purging a folder of 70 000 messages" (60 s timeout), the known load flake in HANDOFF. Alone:
  `Test Files 1 passed (1)`, `Tests 13 passed (13)`.
- `signatures.int.test.ts`: `Tests 8 passed (8)`.
- Web e2e full suite (desktop + mobile, 6 workers): `628 passed`, `255 skipped`, `3 failed` — `remove-mailbox` keyboard
  test (Tab order: the menu has the new "Podpis" entry; test updated), `forward.spec` "pripravljam …" chips and
  `domain-view` Empty Trash on mobile (timing under load). Rerun of those three files: `44 passed`.
- `signature.spec.ts` desktop, `--repeat-each=4`: `40 passed`; desktop + mobile `--repeat-each=2`: `40 passed`.
- Stack E2E (`STACK_E2E_RESET=1 pnpm test:e2e:stack`): first runs failed only in the new test's own assertions
  (attribute order of `<img>`, CRLF line ends in Mailpit's text) — the content was right; fixed. Final run
  (`STACK_SKIP_BUILD=1`, same build): `15 passed (3.3m)`, including "signature from the mailbox menu: Mailpit gets it
  below the text in the HTML and the text/plain part (TASK-041)".

## Deliberate breaks
1. Ownership filter (`.where("user_id", "=", p.userId)`) removed from the `PUT` update in `SignaturesService`:
   `× only the caller's own mailboxes …`, `× the service is reusable without HTTP …` — `Tests 2 failed | 6 passed (8)`.
   Restored: `Tests 8 passed (8)`.
2. `sanitizeSignatureHtml` allowed `http:` images: `× refuses data:, cid:, http: and javascript: images …`,
   `× is empty for blank input …` — `Tests 2 failed | 9 passed (11)`. Restored: `Tests 11 passed (11)`.

## Screenshots
`docs/tasks/TASK-041/`: `settings-*`, `composer-new-*`, `composer-reply-*`, `composer-forward-*`, each for
`desktop`/`mobile` × `light`/`dark` (made with `SHOTS=light|dark` on `signature.spec.ts`; the image is a synthetic
stand-in logo served by the test).

## NOT RUN
- Nothing against a real mailbox or prod (rules).

## Docs updated
`docs/technical/{api,accounts,database,web}.md`, `docs/03-DECISIONS.md` (ADR-067), `docs/tasks/TASK-041-signatures.md`.
HANDOFF and the task index are left to the coordinator.

## Open questions / risks
- Signature images load from their own host in the composer and at the recipient (as in Outlook/Gmail).
- TASK-042 (MCP) can call `SignaturesService.get/set` directly.

## Suggested commit message
feat: email signatures per mailbox, inserted by the composer (TASK-041)
