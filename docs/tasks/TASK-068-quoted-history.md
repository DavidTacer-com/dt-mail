# TASK-068 — Collapsed quoted history (Gmail-like)
Depends on: TASK-016 (reading view), TASK-018 / 018e (composer, docked reply), TASK-041 (signatures), ADR-025, ADR-040
Read first: docs/00-MANIFEST.md, ADR-025, ADR-040, ADR-067, ADR-085, `packages/mail-html/src/sanitize.ts`,
`apps/web/app/_lib/compose.ts`, `apps/web/app/_lib/editor-schema.ts`, `apps/web/app/_components/MessageCard.tsx`

## Goal
The Owner's complaint: Odgovori opens a composer with the whole earlier conversation quoted under the signature
("klobase"). As in Gmail, the history is tidy: hidden behind a small "⋯" but available, and still sent so recipients in
other clients keep the context. The reading view hides the quoted history a message carries, since the thread shows the
earlier messages already.

## Scope
1. **Composer** (Odgovori, Odgovori vsem, a message's own reply): the quote is a `quotedHistory` node shown collapsed
   behind "⋯" (aria-label "Pokaži citirano besedilo" / "Show trimmed content"); "⋯" opens it in the editor to read or
   edit and closes it again. The quote is saved in the draft and sent. The signature stays above it. A reopened draft
   starts collapsed. Undo, autosave and scheduled send are unaffected (opening is view state, no document change).
   Posreduj keeps its forwarded part visible (read-only, as before): a forward's content is what the user sends.
2. **Sent HTML** in Gmail's structure: `<div class="gmail_quote"><div class="gmail_attr">Dne …, X je napisal:</div>
   <blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">…</blockquote></div>`.
   The api's sanitiser keeps exactly the classes `gmail_quote` and `gmail_attr` in the user's own HTML. Text part: the
   attribution line, then "> " quoting.
3. **Reading view**: a trailing quote (Gmail, Outlook desktop and web, Apple Mail, Thunderbird, plain-text "> " runs with
   "On … wrote:") behind "⋯" under the message. The sanitiser marks recognised quote markup of received mail
   (`data-dt-quote`, `BODY_VERSION` 2); `@dt-mail/mail-html` `splitQuotedHtml` / `splitQuotedText` decide on the stored
   body. Conservative: only a quote that ends the message, never text after it, a quote-only message shown whole,
   forwards never trimmed.

## Decisions already made
ADR-085. No new runtime dependency, no migration. Product decisions without the Owner: `TASK-068.feedback.md`.

## Tests
- Unit: `packages/mail-html/src/quote.test.ts` (Gmail, Outlook desktop + web, Apple Mail, Thunderbird, plain text,
  quote-only, inline replies, forwards, sanitiser markers and own classes); `apps/web/app/_lib/signature.test.ts`
  (editor schema, text part), `compose.test.ts` (reply HTML).
- E2E (desktop + mobile): `e2e/quoted-history.spec.ts`; composer specs updated for the collapsed quote.

## Acceptance criteria
- A reply shows "⋯" instead of the quote; it opens and closes; the draft and the sent body contain the gmail_quote block.
- The reading view collapses a trailing quote and never hides new text; a message that is only a quote shows whole.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, e2e green; `ci-ok` green.
