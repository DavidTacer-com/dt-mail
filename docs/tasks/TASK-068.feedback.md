# TASK-068 feedback — Collapsed quoted history (Gmail-like)
Status: DONE — one PR into `dev` (branch `feat/TASK-068-quoted-history` from origin/dev `6ce5a3c`), not merged.

## Models used (part — tier — subagent yes/no)
All parts (design, sanitiser, quote detection, composer, reading view, tests, docs) — high — no subagents.

## Found at the start
- The reply quote was a bare `<blockquote>` with the attribution as its first paragraph, inline in the editor and always
  visible. No mail client recognises that as a quote to collapse.
- The sanitiser (ADR-025) dropped every `class` and `id`, so neither our own Gmail-style markup nor the markers of other
  clients (`gmail_quote`, `type="cite"`, `divRplyFwdMsg`) survived into a draft or a stored body.
- Web unit tests run in Node without a DOM, so quote detection is pure string code in `@dt-mail/mail-html` (testable on
  synthetic fixtures) instead of DOM code in the web renderer.

## Product decisions (Owner unavailable; Gmail-like defaults, ADR-085)
1. **Which composers collapse:** Odgovori, Odgovori vsem and a message's own reply (also from a reply reminder). Posreduj
   keeps its forwarded part visible below the text as before: a forward's content is what the user is sending, and the
   api builds it read-only (TASK-018d). Gmail also shows a forward's content.
2. **Collapsed every time a window opens** (a new reply and a reopened draft), as Gmail. Opening is view state only: not
   stored in the draft, never an undo step, never an autosave (an opened-and-closed untouched reply is still not stored).
3. **The quote stays editable** once opened (Gmail: same); deleting it is possible and is then not sent.
4. **Signature above the quote** as today (TASK-041 rules unchanged; the cut now starts at `div.gmail_quote`, older
   drafts at `<blockquote>`).
5. **Sent HTML** is Gmail's structure; the browser normalises the rule's inline style to
   `margin: 0px 0px 0px 0.8ex; border-left: 1px solid rgb(204, 204, 204); padding-left: 1ex;`, which is exactly what Gmail
   itself sends, so this was kept rather than fought. **Text part:** "Dne …, X je napisal:" then "> " lines, ">" alone on
   an empty line, "> > " one level down.
6. **Reading view hides only a trailing quote:** a quote followed by anything the sender wrote (inline replies, a list
   footer) is shown whole; a message that is only a quote is shown whole; a forward (Gmail/Apple forward marker, or a thread
   subject that starts with Fwd/FW/Posl./WG/TR/RV/I, also after "Re:") is never trimmed, since Outlook writes a forward's
   header exactly like a reply's. The sender's signature above the quote stays visible. Text after the quote that is
   itself an attribution (Apple's second cite block) counts as quote.
7. **"⋯" placement:** under the message body (reading view) and in place of the quote (composer), a small pill with the
   label as tooltip and `aria-label`; `aria-expanded` and `aria-controls` tell its state.
8. **Old bodies:** `BODY_VERSION` 2 makes the worker re-fetch and re-sanitise stored HTML bodies by ADR-040 (25 per
   minute per mailbox, newest first). Until a body is re-fetched, its quotes are found by shape and text (attribution
   lines, Outlook header text, trailing blockquotes), which covers Gmail, Outlook, Apple Mail and Thunderbird in Slovenian
   and English and the common other languages.
9. **Outlook inline replies** typed below an Outlook header (inside the quote) are hidden with it: Outlook leaves no marker
   for them (Gmail behaves the same). Opening "⋯" shows them.

## What I implemented
- `packages/mail-html/src/quote.ts` (new, exported as `@dt-mail/mail-html/quote`): `quoteMarker`, `splitQuotedHtml`,
  `splitQuotedText`, `isForwardSubject`, `GMAIL_QUOTE_STYLE`; a small tokenizer over the sanitiser's well-formed output.
- `sanitize.ts`: quote markers → `data-dt-quote` for received mail (no class/id stored, forged markers dropped); in the
  user's own HTML only the classes `gmail_quote` / `gmail_attr`; `BODY_VERSION` 2.
- Web: `replyInit` / `quoteBlock` / `quoteStart` (`compose.ts`), editor nodes `quotedHistory`, `quoteAttribution`, the
  `gmailQuote` blockquote attribute (`editor-schema.ts`), `QuotedHistoryView`, `QuoteToggle`, `plainText` quoting,
  `MessageCard` `Body` split + toggle, AI own-text range stops at the quote, CSS; sl/en strings `quote.show`, `quote.hide`.

## Files changed (path — why)
- `packages/mail-html/src/quote.ts`, `quote.test.ts` — detection and its fixtures; `sanitize.ts` — markers, own classes,
  version; `index.ts`, `package.json` — exports.
- `apps/web/app/_lib/compose.ts`, `editor-schema.ts`, `plain-text.ts` — the quote in the composer and the text part.
- `apps/web/app/_components/QuotedHistoryView.tsx`, `QuoteToggle.tsx` (new), `HtmlSignatureView.tsx` (node view map),
  `Composer.tsx` (signature cut), `MessageCard.tsx` (reading view), `AiAssist.tsx` (own-text range); `globals.css`.
- `packages/i18n/src/{sl,en}.json` — "Pokaži citirano besedilo" / "Show trimmed content", "Skrij citirano besedilo" /
  "Hide trimmed content".
- Tests: `apps/web/app/_lib/compose.test.ts`, `signature.test.ts`; e2e `quoted-history.spec.ts` (new) and the composer
  specs that looked at the visible `<blockquote>` (`compose`, `message-actions`, `signature`, `signature-html`, `ai-assist`).
- Docs: this file, `TASK-068-quoted-history.md`, ADR-085, `docs/technical/web.md`, `sync-engine.md`, `api.md`.

## Deviations from the task (and why)
- Detection lives in `packages/mail-html` (pure string code) and runs in the web renderer on the stored body; the
  sanitiser only keeps the markers. Reason: the web unit tests have no DOM, and the stored body stays the full message
  (the reading view can always show everything).
- No migration; `BODY_VERSION` bumped (re-fetch by the existing ADR-040 machinery) so stored bodies get the markers.

## New dependencies
None.

## How to verify (command — expected result)
- `pnpm vitest run packages/mail-html` — 221 passed.
- `pnpm test` — all unit tests pass.
- `cd apps/web && npx playwright test quoted-history.spec.ts --trace off` — 10 passed (desktop + mobile).

## Test results (real outputs, counts)
- `npx vitest run packages/mail-html` → `Tests  221 passed (221)` (22 in `quote.test.ts`).
- `pnpm test` → `Test Files  109 passed (109)`, `Tests  1353 passed (1353)`.
- `pnpm lint` clean, `pnpm typecheck` clean, `pnpm build` exit 0.
- e2e (desktop + mobile): `quoted-history signature signature-html ai-assist` → `58 passed (1.3m)`;
  `compose message-actions forward thread-view mail-body nudges send send-from-drafts drafts-discard scheduled-send
  mail-security mail-fidelity own-images` → `189 passed, 23 skipped (4.1m)`.

## Deliberate breaks
1. Removed the "nothing the sender wrote follows the quote" check in `splitQuotedHtml` →
   `× never hides text written after a quote (inline replies, a footer)`, `× plain mail without a quote, and a blockquote
   used as formatting, are left alone` (`Tests 2 failed | 20 passed (22)`); restored → `Tests 22 passed (22)`.
2. Kept the user's whole `class` attribute instead of only Gmail's two classes in `sanitize.ts` →
   `× the user's own HTML keeps Gmail's quote structure exactly` (`Tests 1 failed | 220 passed (221)`); restored →
   `Tests 221 passed (221)`.

## NOT RUN
- `pnpm test:int` (Docker suites): no integration code changed; the re-sanitise integration test compares against the
  `BODY_VERSION` constant. CI runs it.
- Real Gmail / Outlook / Apple Mail rendering of a sent reply: needs real accounts (never in tests). The structure is
  Gmail's own; the Owner can confirm by replying from DT Mail to a Gmail address.

## Docs updated
ADR-085; `docs/technical/web.md` (Quoted history, composer), `sync-engine.md` (sanitiser), `api.md` (draft HTML).

## Open questions / risks
- The one-time re-fetch of all stored HTML bodies (`BODY_VERSION` 2) adds IMAP traffic for some hours per large mailbox
  after the release (as TASK-016e did).
- Quote detection by text covers the common languages; a client in another language without markup falls back to
  showing everything (safe).

## Suggested commit message
feat(web,mail-html): collapsed quoted history, Gmail-like (TASK-068)
