# TASK-081 — Forwarded messages in the thread text for MCP and AI
Depends on: TASK-028 (`messageText`), TASK-042 (MCP `get_thread`), TASK-068 (quote rules, ADR-085). No new ADR.
Read first: `packages/mail-html/src/snippet.ts` (`messageText`), `packages/mail-html/src/quote.ts`.

## Goal
Owner report 2026-12-28: a Claude reading mail over the DT Mail MCP connector got only the forwarder's signature from
three forwarded messages ("Claude ne zna prebrat posredovanih sporočil"). Cause: `messageText` stopped at the
"Forwarded message" line, at the signature separator `-- ` before it, or at Outlook's header block, and its HTML path left
out everything inside `gmail_quote` / `blockquote` / `divRplyFwdMsg`, which is where mail clients put a forward. The
reading view already treats a forward as content (ADR-085); the text for MCP and the AI did not.

## Scope
- `messageText({ text, html, subject })`: the sender's own text as before, then the forwarded part when there is one —
  the "Forwarded message" line and kin (Gmail, Apple Mail, Thunderbird, Slovenian and other translations), or, when the
  subject says forward (`isForwardSubject`), Outlook's header block / "Original Message". A forward that only appears
  inside a reply's quoted history (after "On … wrote:", `>` lines or a reply's header block) stays left out.
- Forwarded lines: tags, URLs, `>` marks and separator lines dropped; addresses in `<…>` kept.
- `htmlText(html, { quotes: true })` reads quoted elements as text; `forwardStart` in `quote.ts`.
- Callers pass the subject: MCP `get_thread` / assistant `get_thread` (`mail-tools/read.ts`), AI thread content
  (`assist.service.ts`). The 6,000 / 30,000 character caps are unchanged. No api shape change, no migration.

## Tests
- `snippet.test.ts`: Gmail plain-text forward after a `-- ` signature, Gmail HTML forward, Apple Mail and Slovenian forward,
  Outlook forward by subject (FW:, Posl.:) vs the same block under RE:, a forward only inside a reply's quote.
- `mcp/tools.int.test.ts`: `get_thread` returns the forwarded From line and text of an Outlook forward.

## Acceptance criteria
Lint, typecheck, unit and the MCP integration tests green; `ci-ok` green.
