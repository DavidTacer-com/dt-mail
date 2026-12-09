# TASK-053 — Preview attachments without downloading
Depends on: TASK-030c (attachment content), TASK-031-3 (attachment metadata), TASK-016 (thread view)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-011, ADR-013, ADR-025, ADR-028, ADR-074),
docs/technical/api.md §Image proxy and attachment content, `apps/api/src/media/`, `apps/web/app/_components/MessageCard.tsx`

## Goal
Owner (2026-12-09): "lahko narediva okno, da če to klikneš, lahko vidiš predogled priponke, brez da jo preneseš? Tam kjer
je smiselno — PDF-ji, slike …". Clicking an attachment card opens a preview in the app; the download stays one click away.

## Scope
### 1. API — `GET /api/v1/attachments/:id/preview` (session auth)
- Same scoping as downloads (the caller's tenant and user, mailbox not `removing`); 404 otherwise, 401 without a session.
  No capability token: no shareable URL.
- Kinds and caps: PDF (30 MB), JPEG/PNG/GIF/WebP/AVIF/BMP/HEIC (20 MB), text — plain, CSV, TSV, markdown, log, JSON
  (first 1 MiB only), audio MP3/M4A/Ogg/WAV (50 MB), video MP4/MOV/WebM (100 MB). Kind from the declared type (the file
  extension only for a generic declared type), proven by the sniffed bytes; the served type is the sniffed one.
- Never inline: HTML, SVG, XML, anything script-capable; binary heads with active markup (polyglots) → 415.
- Headers on every answer: `nosniff`, `CSP: default-src 'none'; sandbox; frame-ancestors 'self'`, `X-Frame-Options:
  SAMEORIGIN`, CORP `same-origin`, `private, no-store`, `no-referrer`. Errors `preview_unavailable` 415,
  `preview_too_large` 413. No content or file names in logs.
- `AttachmentMetaDto.previewKind` (nullable enum) for clients.
### 2. Web
- A card with `previewKind` is a button opening the preview; a separate download icon. Other cards: download only.
- `AttachmentPreview`: native modal dialog, full screen on phones; name, size, position, ← → (buttons + keys),
  Download, Close (X/Esc); focus trapped and returned. PDF in an iframe (no `sandbox` attribute — Chromium refuses PDFs
  in sandboxed frames; the response CSP sandbox isolates it), `<img>`, native `<audio>`/`<video>`, text as text content.
- Image thumbnails on the card from the same endpoint.

## Decisions already made (do not re-decide)
ADR-074. No new dependencies (no pdf.js, no server-side renderer). SVG stays download only.

## Out of scope (v1) / later
Office documents, archives, `.eml`, executables: download only. A later server-side conversion (office → PDF in an
isolated worker) can plug into the same endpoint as a new kind. Byte ranges for video seeking / Safari video.

## Tests
- Unit: `preview-type.test.ts` (signatures, kinds, caps at the exact boundary, polyglots, text detection, decoding).
- Integration (real Dovecot): `attachment-preview.int.test.ts` — PDF, PNG, JPEG declared as PNG, generic `.pdf`, HTML
  as image, PDF-first and HTML-first polyglots, SVG, HTML, binary "text" → 415; windows-1250 text; 1 MiB truncation;
  size cap 413 (exact boundary); 401, cross-user/tenant 404, removed mailbox 404, paused 503; headers on errors too.
- E2E: `attachment-preview.spec.ts` (open/close/keys/focus trap, image, PDF frame + headers, text escaped, audio,
  refused file, download, phone full screen), `attachment-preview-pdf.spec.ts` (PDF visible in Chromium's viewer).

## Must not touch
`/content` behaviour (only refactored onto the shared lookup), the mail iframe (ADR-028), prod, servers.

## Allowed dependencies
None new.

## Acceptance criteria
- PDF, image, text, audio previews open from the card on desktop and phone, in both themes; Download works from the
  card and the preview; hostile files are never served inline.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm api:check` green; touched int and e2e specs green; CI `ci-ok` green.
