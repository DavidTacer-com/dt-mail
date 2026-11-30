# TASK-018d — Forward properly: full composer, forwarded original, attachments included
Depends on: TASK-018 (composer, drafts API, uploads), TASK-018-2 (drafts worker, `@dt-mail/mime`), TASK-019 (send),
TASK-018c (send reliability), TASK-016 / TASK-030c (attachments, capability URLs)
Read first: docs/technical/api.md §Drafts and uploads, §Send; docs/technical/sync-engine.md §Mail jobs;
docs/technical/web.md §Composer; ADR-002, ADR-011, ADR-013, ADR-025, ADR-030, ADR-051

## Goal
Owner on prod, 2026-11-30: "Posreduj" opens an odd window (a small box under the conversation, empty body, no quoted
original) and the original's attachments are not included; he uploads them again. Forward must open the full
composer with the original quoted and its attachments included by default; he removes what he does not want.

## Scope
### 1. Forward a message (api, ADR-054)
- `POST /api/v1/messages/:id/forward` `{ timeZone? }` → 201 `Draft`; Idempotency-Key as usual. The message must be the
  caller's (else 404, nothing made). Body not downloaded yet → 409 `conflict` `body_pending` (and requested).
- The draft: the original's mailbox, `Fwd: …` without doubling `Fwd:`/`FW:`/`WG:`/`Posl.:`, empty To, `html` with an
  empty line (the signature once identities have one), and a separate, non-editable forwarded part
  (`forwardedHtml`/`forwardedText`): "---------- Posredovano sporočilo ----------", Od, Datum, Zadeva, Za, Kp (when
  the original had Cc), then the sanitised original HTML as stored, or the text escaped with its line breaks.
- Attachments: every regular attachment, plus inline images the HTML refers to by `cid:`, become `pending` uploads of
  the caller (new ids). Migration `0033_forward`: `uploads.state/error_code/source_attachment_id/content_id`, nullable
  `content`, `drafts.forwarded_html/forwarded_text`.
- Send refuses pending (409 `attachmentIds: pending`), failed (400 `failed`) and > 25 MB together (400 `too_large`);
  `PUT` may keep an oversized set from a forward, never grow it.
### 2. Worker
- `forward.fetch` on the original's mailbox: read-only EXAMINE, UIDVALIDITY check, `download` of each part (25 MB cap)
  into its copy (`ready`), or `failed` (`unavailable`, `too_large`); then re-queue `draft.append`. Retries by the runner;
  a job that ends for good fails what is still pending.
- `draft.append` and `outbox.send` append the forwarded part and carry ready uploads; `content_id` → inline part.
  No In-Reply-To/References and no `X-Forwarded-Message-Id` on a forward (ADR-054).
### 3. Composer (web)
- "Posreduj" calls the endpoint and opens the draft like "Novo sporočilo" (docked or expanded dialog, full screen on a
  phone), focus in Za. The forwarded part shows below the editor in the sandboxed mail frame; files are chips with
  "pripravljam …" until ready (the window polls the draft), failed copies red, removable like uploads; over 25 MB a
  clear alert; "Pošlji" says why it cannot send yet.
- The cause of the odd window: forward opened as an inline reply box under the thread (`inline: threadId`) and put the
  original into TipTap, which drops what it cannot model; now it is a full window and the original is not in the editor.
### 4. Reply
- Reply quotes under "Dne {date} je {name} napisal:" and never carries attachments (unchanged behaviour, checked).

## Decisions already made (do not re-decide)
Uploads in Postgres (`bytea`) for the beta; attachment content is not cached (ADR-011); the api never talks IMAP in a
request path for drafts (TASK-018).

## Tests
- Integration (api, `forward.int.test.ts`): draft shape, header block (sl, en, Kp), copies pending with new ids and
  sources, inline only when referenced, jobs queued; 404 for another user's or an unknown message, 401; idempotent
  replay and 422 on reuse; subject prefixes; body pending/failed; time zone validation; send refusals and the PUT rule.
- Integration (worker, `forward.int.test.ts`, Dovecot): same bytes and types fetched over IMAP (the cache-missing
  path), Drafts copy with files and inline image; sent message with the header block, no threading headers, no
  `X-Forwarded-Message-Id`; part gone / source gone / too large; a job failing for good fails its copies.
- Unit: forward builder (subjects, escaping, zones, cids), MIME inline parts, compose helpers.
- E2E (`forward.spec.ts`, desktop + mobile): full composer, focus, forwarded part, chips pending → ready, remove one,
  send; send waits for pending, failed copy blocks until removed; HTML original shown. `compose.spec.ts`: reply header.
- Stack E2E (`beta.spec.ts`): forward of a message with two real attachments, one removed, Mailpit gets the other with
  the same bytes and the header block.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, other streams' code paths beyond the shared draft/send build.

## Allowed dependencies
None new.

## Acceptance criteria
- Posreduj on prod-like data opens the full composer with the original and its attachments; the sent message carries
  them. All checks green locally and in CI; screenshots in `docs/tasks/TASK-018d/`; deliberate breaks in the feedback.
