# TASK-078 — Remove the forwarded message (and a reply's quote) in the composer
Depends on: TASK-018d (ADR-054), TASK-068 (ADR-085). Decision: ADR-089.
Read first: `apps/web/app/_components/Composer.tsx` (forwarded part), `QuotedHistoryView.tsx`,
`apps/api/src/drafts/drafts.service.ts` (`update`).

## Goal
Owner feedback 2026-12-23: in "Posredovanje" the correspondence below cannot be deleted. Let the user drop it; check the
same for a reply.

## Scope
- Api: `DraftUpdateDto.dropForwarded?: boolean`; `true` clears `forwarded_html`/`forwarded_text` and removes inline
  uploads (`content_id` set) from `attachment_ids`. OpenAPI and client regenerated. No migration.
- Web: trash button "Odstrani posredovano sporočilo" beside the caption → confirm dialog → `ComposeFields.dropForwarded`
  (part hidden, inline attachments dropped, flag on every later PUT). Fake api mirrors the api.
- Web: × "Odstrani citirano besedilo" beside a reply's "⋯" deletes the `quotedHistory` node (undoable).

## Tests
- `apps/api/src/drafts/forward.int.test.ts`: flag clears the part and inline images, files stay, cannot come back,
  repeat is harmless, non-boolean 400, another user 404.
- `e2e/forward.spec.ts`: cancel keeps it; confirm removes it from the window, the PUT carries the flag, the sent draft
  has no forwarded part and both files.
- `e2e/quoted-history.spec.ts`: × removes the quote from the editor and the saved html/text; Ctrl+Z restores it.

## Acceptance criteria
Lint, typecheck, unit, the drafts integration tests and the forward / quoted-history e2e green; `ci-ok` green.
