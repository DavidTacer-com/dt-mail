# TASK-053 feedback
Status: DONE (PR to dev; waiting for CI and the coordinator's review)

## Models used
Lead and all parts: high tier, no subagents (the security decisions needed one context).

## What I implemented
- **API** `GET /api/v1/attachments/:id/preview` (`apps/api/src/media/attachment-preview.controller.ts`): session auth only
  (no capability token, no shareable URL), scoping shared with `/content` through the new `attachment-source.ts`
  (`/content` refactored onto it, behaviour unchanged, its tests still green), one per-mailbox IMAP limiter for both.
- **Type decision** (`preview-type.ts`): kind from the declared type (extension only for generic types), proven by
  magic bytes in the first 4 KiB, served as the sniffed type; active markup in a binary head is refused (polyglots); HTML,
  SVG, XML never a kind. Text decoded server-side (BOM → part charset → UTF-8 → windows-1250), first 1 MiB,
  `X-Preview-Truncated`. Size caps by kind → 413. Lock-down headers on every answer including errors.
- `AttachmentMetaDto.previewKind`; error codes `preview_unavailable` (415), `preview_too_large` (413); `imap-part.ts`
  takes `maxBytes` and returns the part's charset.
- **Web**: `AttachmentPreview.tsx` (native modal dialog, phone full screen, ← →, Download, Close/Esc, Tab wraps, focus
  returns); cards in `MessageCard.tsx` (preview button + download icon; others download only; thumbnails from the
  session endpoint); `MailApi.attachmentPreviewUrl/attachmentPreviewText` (live + fake); i18n sl/en; icon `next`.
- ADR-074; `docs/technical/api.md` §Attachment preview; `docs/technical/web.md`.

## Key finding (decides the PDF approach)
Checked in this session's Chromium with a local test server (synthetic PDF): a PDF served with `Content-Security-Policy:
default-src 'none'; sandbox` (also with `frame-ancestors 'self'`, CORP) renders in Chromium's viewer; the same PDF in an
iframe with **any** `sandbox` attribute (empty, `allow-same-origin`, `allow-scripts`) shows Chromium's error page. So
the PDF iframe carries no `sandbox` attribute and the response CSP is the sandbox (ADR-074). Images/audio/video use
plain elements; text is text content of a `<pre>`. The headless shell has no PDF viewer, so the PDF-visible e2e runs on
the full Chromium build (`channel: "chromium"`, installed by `playwright install chromium`).

## Screenshots (fixture mail, synthetic files) — `docs/tasks/TASK-053/`
- `cards-desktop-light.png` — cards: preview button + download icon, image thumbnail.
- `preview-pdf-desktop-light.png`, `preview-pdf-desktop-dark.png` — PDF in the browser viewer.
- `preview-text-desktop-dark.png` — CSV as escaped text (`<b>` shown literally).
- `preview-image-phone-light.png`, `preview-image-phone-dark.png`, `preview-pdf-phone-light.png` — phone, full screen.
Re-make with `SHOTS_DIR=<dir> npx playwright test e2e/attachment-preview-shots.spec.ts`.

## Proof (this session, 2026-12-09)
- `pnpm lint` exit 0 · `pnpm typecheck` exit 0 · `pnpm test`: `Test Files 90 passed (90) · Tests 1133 passed (1133)`
  (36 new in `preview-type.test.ts`) · `pnpm api:check`: "openapi.json and src/schema.ts are current".
- Integration (`apps/api/src/media/` + `mail.int.test.ts`, real Postgres + Dovecot): `Test Files 4 passed (4) · Tests 39
  passed (39)`; the new file has 9 tests. The request log lines show `"route":"/api/v1/attachments/:id/preview"` only.
- E2E (production build): `attachment-preview.spec.ts` + `thread-view.spec.ts`, desktop + mobile: `37 passed, 3 skipped`
  (skips = phone-only/desktop-only tests); `attachment-preview-pdf.spec.ts`: `1 passed, 1 skipped (mobile)`.

## Deliberate breaks
1. Markup check removed from `servedType` → int test fails: `polyPdfFirst: expected [ 'polyPdfFirst', 200 ] to deeply
   equal [ 'polyPdfFirst', 415 ]`; restored → `Tests 9 passed (9)`.
2. `sandbox` dropped from the preview CSP → 3 int tests fail (`Expected: "default-src 'none'; sandbox; frame-ancestors
   'self'"`, `Received: "default-src 'none'; frame-ancestors 'self'"`); restored → 9 passed.
3. `mb.user_id` condition removed from the shared lookup → cross-user test fails (`expected [ 503, 'unavailable' ] to
   deeply equal [ 404, 'not_found' ]`: another user reached the owner's mailbox); restored → passes.
4. `sandbox=""` added to the PDF iframe → `attachment-preview-pdf.spec.ts` fails (`Received: ""`); restored → passes.
   (The viewer itself shows the error page in a sandboxed frame — the manual check above.)
5. Found while testing: a UTF-16LE BOM (`FF FE`) is also a valid MPEG frame sync, so UTF-16 text was refused; the BOM is
   now checked first (unit test).

## Deviations / notes
- PR size ≈ 1,950 changed lines including the generated OpenAPI schema, tests, screenshots-free docs; over the ~1500
  guideline because API, web and tests of one security decision belong together.
- Not done (v1, in the spec): office/archive/`.eml` conversion; byte ranges (video seeking; Safari may refuse video
  without ranges → the preview shows "cannot preview" with Download); iOS shows PDFs in a frame as one page (phone hint).
- `previewUrl` (signed inline URL) is kept in the API for other clients; the web app no longer uses it.
- Firefox/Safari PDF behaviour under the CSP sandbox is NOT RUN (no such browsers here); the fallback is the Download
  button and the phone hint.
