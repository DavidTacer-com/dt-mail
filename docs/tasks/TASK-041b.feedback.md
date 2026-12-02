# TASK-041b feedback — HTML signatures
Status: DONE (pending CI on the PR)

## Models used (part — tier — subagent yes/no)
- Plan, sanitiser, api, web, tests, docs — high — no (one lead session, stream C27).

## Pipeline
Local runs only; CI duration is recorded on the PR.

## What I implemented
- **Cleaning** (`@dt-mail/mail-html`): `sanitizeHtmlSignature` — its own allow-list for pasted HTML of designed
  signatures (layout tables with checked attributes, div/span/p/br/hr, headings, inline formatting, `font`, `center`;
  `style` limited to a CSS property list with the received-mail value rule; `display` only as a box type; links
  `https:`/`mailto:`/`tel:` forced to a new tab; images `https:` only). Scripts, event handlers, forms, frames, objects,
  `<style>`/`<link>`/`<meta>`, comments, `class`/`id`, `url()`, `expression()`, `position`, `data:`/`http:`/`cid:` images,
  `javascript:` and hidden elements (with their content) go. It reports *names* of what it removed (elements,
  attributes, CSS properties) and counts of dropped images and links. `sanitizeSignature(html, mode)` picks the rules.
- `signature-shared.ts` (new entry `@dt-mail/mail-html/signature-shared`, no dependencies, used by web and api):
  limits (simple 10 240, HTML 32 768 bytes), `SIGNATURE_ATTR`, `signatureBlock` (the marked body block
  `<div data-dt-signature="html">`, code line breaks → one space), `signatureText` (now also reads tables: rows/blocks
  on lines, cells apart by a space, links with their address incl. `tel:`, images as `[alt]`).
- `sanitizeMailHtml` keeps `data-dt-signature="html"` on a `div` only in `remoteImages: "keep"` (the user's own
  composer HTML); received-mail output is unchanged (no `BODY_VERSION` bump).
- **DB**: migration `0043_signature_mode` — `signature_mode` (`simple` | `html`, default simple), size check 32 768.
- **API**: `SignaturesService` takes `mode` (left out = stored mode), cleans by mode, limit by mode; `preview()`;
  `POST /mailboxes/:id/signature/preview`; `SignatureDto.mode`, identities `signatureMode`; input up to 200 000
  characters with a 512 KB JSON parser on the signature routes only; forward drafts, `bodyWithSignature` (MCP
  `create_draft`/`update_draft`, assistant `prepare_draft`) use `signatureBlock`. MCP `set_signature` takes `mode`
  (text = simple), returns `mode`, `cleaned` from the removal report in HTML mode; `get_signature` returns `mode`.
- **Web**: "Način" (Urejevalnik / HTML koda) in the signature dialog; `SignatureHtmlField` (code textarea, debounced
  server preview in `MailFrame` with `ownImages`, removed-items note, 32 KB check before saving). Composer:
  `htmlSignature` atom node (`editor-schema.ts`) + `HtmlSignatureView` (sandboxed frame, click cover, × button);
  `signatureFor` inserts the block; `plainText` uses `signatureText`; paste strips the marker; serialising re-checks the
  HTML in an inert document. `settled` now also ignores TipTap's trailing empty paragraph after a non-paragraph block.
- i18n sl/en; docs: ADR-070, api.md, accounts.md, database.md, web.md, mcp.md; this task's spec.

## Files changed (path — why)
- `packages/mail-html/src/{signature,signature-shared,sanitize,index,fixtures}.ts`, `package.json` (new export),
  `signature-html.test.ts` — cleaning, shared helpers, samples, XSS corpus, tests.
- `packages/db/src/migrations/{0043_signature_mode,index}.ts`, `schema.ts` — column, check.
- `apps/api/src/account/{signatures.service,account.dto,mailboxes.controller,account.controller}.ts`, `setup.ts`,
  `drafts/drafts.service.ts`, `mail-tools/drafts.ts`, `mcp/tools.ts` — mode, preview, limits, block in drafts.
- `apps/api/src/account/{signatures,account,mailboxes}.int.test.ts`, `mcp/mcp.int.test.ts`, `ai/assistant.int.test.ts`.
- `packages/api-client/*` — regenerated.
- `apps/web/app/_components/{HtmlSignatureView,SignatureHtmlField}.tsx` (new), `{MailboxDialog,SignatureEditor,RichEditor,MailFrame}.tsx`;
  `app/_lib/{compose,editor-schema,plain-text,signature,mail-frame}.ts`, `api/{types,live,fake,fixtures}.ts`, `signature.test.ts`.
- `apps/web/e2e/{signature-html.spec,mock-api,signature.spec}.ts`, `e2e-stack/beta.spec.ts`; `packages/i18n/src/{sl,en}.json`.

## Deviations from the task (and why)
- `blockquote` is not kept in HTML signatures: the composer finds the quoted history by the first `<blockquote>` after
  the signature (ADR-070).
- The stored code keeps its formatting; only the body block (`signatureBlock`) turns line breaks into spaces — TipTap's
  parser drops `"\n  "` text nodes, which could glue words together.
- `PUT` without `mode` keeps the stored mode (not "simple"), so a client that knows no modes cannot flatten an HTML
  signature.
- PR is ~2 250 changed lines (≈ 560 of them the generated client/OpenAPI, ≈ 700 tests); over the ~1 500 guideline.
- Existing tests adjusted to the new contract only: responses/identities carry `mode`/`signatureMode`, the PUT body
  carries `mode`, the raw-input limit moved from 50 001 to 200 001 characters.

## New dependencies
None.

## How to verify
- `pnpm test` (mail-html `signature-html.test.ts`, web `signature.test.ts`).
- `pnpm test:int apps/api/src/account/signatures.int.test.ts apps/api/src/mcp apps/api/src/ai/assistant.int.test.ts`.
- `pnpm --filter @dt-mail/web test:e2e e2e/signature-html.spec.ts`.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack -g "HTML signature"`.
- Manually: mailbox "⋯" → Podpis → HTML koda → paste a signature → preview and note → Shrani → Novo sporočilo.

## Test results (real outputs, this session)
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm api:check`: "openapi.json and src/schema.ts are current".
- `pnpm test`: `Test Files 86 passed (86)`, `Tests 1062 passed (1062)`.
- Integration (account, mcp, assistant, db): `Test Files 20 passed (20)`, `Tests 169 passed (169)`. Full `pnpm test:int`:
  `Test Files 78 passed (78)`, `Tests 765 passed (765)`.
- Web e2e `signature-html.spec.ts` desktop + mobile, `--repeat-each=2`: `24 passed (43.3s)`.
- Neighbouring suites (signature, compose, forward, ai-assist, small-fixes, remove-mailbox, sender-name): `114 passed`,
  3 failed → 2 were the new `mode` field in a PUT-body assertion (updated); 1 is a pre-existing mobile flake (below).
  After the fix, `signature.spec.ts -g settings --repeat-each=3`: `11 passed`, 1 failed (the same mobile flake).
- Stack E2E (`STACK_E2E_RESET=1 pnpm test:e2e:stack`): `17 passed`, 1 failed — the new test "HTML signature from the code
  field: Mailpit gets the styled table intact in HTML and readable in text/plain (TASK-041b)" passed; the failure is
  TASK-045's mark-all-read test (below). Rerun of both alone: HTML signature passed, TASK-045 failed again.

## Deliberate breaks
- Sanitiser attribute filter replaced by "keep every attribute" (`next[k] = v` for all, `allowedAttributes: false`):
  `signature-html.test.ts` → 11 failed (real-world samples, XSS vectors 1, 32, 34, 35, 42, whole corpus, report,
  attribute values). Restored → `Tests 62 passed (62)`.

## NOT RUN / known flakes (not caused by this change)
- `e2e/signature.spec.ts` "set a signature from the mailbox menu" fails on **mobile** intermittently in this container:
  reproduced on a clean `origin/dev` worktree (3 of 6 with `--workers=1`). The bold first line is replaced by the link
  (selection still active when the link is applied). Not touched here.
- Stack E2E TASK-045 "Označi vse kot prebrano over 60 …": 60 messages appended within one second; "Bulk … 0" is not
  among the first 50 listed (order among equal dates), so `waitForThread` times out. Fails alone too; unrelated.

## Screenshots
`docs/tasks/TASK-041b/`: `settings-html-{desktop,mobile}-{light,dark}.png` (HTML mode, preview, removed note),
`composer-html-{desktop,mobile}-{light,dark}.png` (new message with an HTML signature block).

## Open questions / risks
- In the mail frame `img { height: auto }` lets an image sized only by `height` show at its intrinsic size (the social
  icons in the screenshots use an 80 px stand-in). Pre-existing frame rule, recipients' clients follow the attribute.
- An HTML signature is not editable inside a message (only removed / swapped); editing is in the settings.

## Suggested commit message
feat(TASK-041b): HTML signatures — code mode with live preview, own allow-list, one block in the composer (ADR-070)
