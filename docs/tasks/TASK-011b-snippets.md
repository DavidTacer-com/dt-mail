# TASK-011b — Clean preview snippets
Depends on: TASK-010 (bodies, `messages.snippet`), TASK-011 (threads, `threads.snippet`), TASK-012-2 (sync runner).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-025, ADR-038), docs/technical/sync-engine.md (§Bodies,
§Snippets), `apps/worker/src/bodies/fetch.ts`, `packages/mail-html/src/sanitize.ts`.

## Goal
The thread list shows the human text of a message under its subject, as Outlook does: the hidden preheader when the
HTML has one, otherwise the first words a reader sees. Never markup, tracking URLs, separator lines or the sender's
brand repeated. Existing rows on prod get the new snippets without a resync.

Owner feedback on prod (2026-11-29, relayed by the coordinator), compared with Outlook:
1. Raw HTML in a snippet, e.g. `<section> <h2 class="heading-large" style="margin: 0; font-f…`: the text/plain part
   carried HTML, or the snippet came from the wrong part.
2. Noise: long tracking URLs in parentheses ("Hub ( https://link…/click?…"), bare URLs, `-----` lines, the brand name
   repeated from the sender.
3. Where the HTML has a hidden preheader at the top of the body, Outlook shows it.

## Scope
### 1. `buildSnippet` in `@dt-mail/mail-html` (pure, unit-tested)
- `buildSnippet({ text, html, fromName }) → string | null`, `SNIPPET_LENGTH` = 200, `SNIPPET_VERSION` = 1.
- `htmlText(html) → { text, preheader }`: sanitize-html with no allowed tags as the parser (no new dependency); line
  breaks at block elements; no content of `script`, `style`, `head`, `title`, `template`, `svg` …; hidden elements
  (`display:none`, `visibility:hidden`, `mso-hide:all`, `opacity:0`, `max-height:0`, `max-width:0`, `font-size:0`,
  `overflow:hidden` with zero height or width, `hidden` attribute) left out; quoted replies (`blockquote`, Gmail quote
  and signature classes, Outlook `divRplyFwdMsg`) left out. The preheader is the first hidden element that starts
  within the first 200 visible characters and has text after removing padding (zero-width and format characters).
  Image `alt` text is not read (logos repeat the sender).
- Order: preheader → visible HTML text → text/plain; a text/plain part that looks like HTML (≥ 2 known tags) is read
  as HTML. A candidate that is empty after cleaning falls through to the next.
- Cleaning per line: stop at a signature (`-- `), an "Original/Forwarded message" separator, an Outlook `____` line or an
  Outlook `From:` + `Sent:`/`Date:` header block; skip `>` quotes and "On … wrote:" / "napisal(a):" lines; drop URLs
  (`http(s)`, `ftp`, `www.`, `mailto:`), URL-only parentheses / brackets / angle brackets; skip lines of only separator
  characters. Then: drop any tag and a tag cut off at the end, collapse whitespace, drop a leading copy of the
  sender's display name when at least 20 characters remain, cut at 200 with `…` (at a word boundary within the last
  30 characters).

### 2. Worker at fetch time
- `fetchBody(client, uid, fromName)` builds the snippet from the text and the received HTML (before sanitising, within
  the tag cap); `syncBodies` passes the first sender's name. `makeSnippet` is removed.
- `storeBody` stores `snippet_version = SNIPPET_VERSION`.

### 3. Existing rows (ADR-038)
- Migration `0022_snippet_version`: `messages.snippet_version smallint not null default 0`; index
  (`mailbox_id`, `snippet_version`) where `body_state = 'fetched'`.
- `rebuildSnippets(deps, mailboxId, { limit })` (`apps/worker/src/bodies/snippets.ts`): one transaction per batch
  (default 200): thread lock, fetched rows below `SNIPPET_VERSION` with their stored body, `buildSnippet`, one update,
  thread refresh and change records for changed rows only. A row without a stored body keeps its snippet. Logs counts
  only (`snippets rebuilt`: `scanned`, `changed`, `ms`).
- The sync runner's cycle runs up to 10 batches after the eager bodies.

## Decisions already made (do not re-decide)
- No new dependency; the sanitiser's parser does the text extraction.
- Snippet length stays 200 (columns allow 300).
- No API or web change: the thread list already shows `snippet`.

## Tests
- Unit (`packages/mail-html/src/snippet.test.ts`), synthetic fixtures: preheader with each hiding style, from
  sanitised HTML, a hidden block far down, padding-only preheader, preheader over text/plain; text/plain with HTML, a
  cut-off tag, no tags/entities/style text; tracking URLs, separators, leading sender name; replies in text and HTML;
  exact length boundaries (200, 201), empties.
- Integration (`apps/worker/src/bodies/snippets.int.test.ts`, Dovecot + Postgres): snippets at fetch time and their
  version; rebuild of old rows in batches of one (resumable), thread snippets follow, change records only for changed
  rows, no snippet text in logs, a row without a body keeps its snippet, other mailboxes untouched.
- Deliberate breaks: tag removal off → unit test fails; the rebuild not writing the version → integration test fails.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `apps/web`, `infra/prod/**`.

## Allowed dependencies
None new.

## Acceptance criteria
- New and rebuilt snippets contain no tags, no URLs, no separator lines; a hidden preheader wins.
- All checks pass: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm api:check`, `pnpm test:int`.
- Feedback written (`TASK-011b.feedback.md`), docs updated (`sync-engine.md`, `database.md`), ADR-038.
