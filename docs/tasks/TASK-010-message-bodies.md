# TASK-010 — Body parsing and storage
Depends on: TASK-009 (messages, locations). Account tables from stream A are still not used (MailboxDirectory).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-003, ADR-011, ADR-014, ADR-016, ADR-023, ADR-025),
docs/02-ARCHITECTURE.md §3, §4.2 step 3–4, docs/DEVELOPMENT-RULES.md §17, docs/technical/sync-engine.md

## Goal
The worker stores the readable body of every message received in the last 90 days: plain text, server-side
sanitised HTML and a snippet for the list, plus metadata of every attachment (name, type, size, part number), without
downloading any attachment. Older bodies are fetched when asked for by message id (lazy). A regression corpus of
awkward mail parses without loss.

## Scope

### 1. Migration `0008_message_bodies` (`packages/db`)
- `messages`: `snippet` (≤ 300), `body_state` (`pending` | `fetched` | `failed`, default `pending`), `body_error`
  (short kind, ≤ 100); partial index for pending messages per mailbox by `received_at`.
- `message_bodies`: PK `message_id`, `tenant_id`, `text_body`, `html_body` (sanitised), `remote_images`, `truncated`,
  `fetched_at`; FK to messages with cascade.
- `attachments`: `id`, `tenant_id`, `message_id`, `part_id` (IMAP part number), `filename`, `mime`, `size` (encoded),
  `content_id`, `inline`, `storage_key` (null: fetched from IMAP on demand); unique (`message_id`, `part_id`).
- Bodies stay in Postgres for the beta: no object storage, no S3 stand-in (ADR-016 stays open; ADR-025).

### 2. Worker (`apps/worker/src/bodies`)
- `structure.ts` `planBody(BODYSTRUCTURE)`: text parts to download (alternative: first plain, last HTML; other
  multiparts: every inline text part) and attachment metadata (attachments, named parts, non-text parts, embedded
  messages, calendar; inline images with Content-ID marked `inline`; signatures skipped).
- `fetch.ts` `fetchBody(client, uid)`: BODYSTRUCTURE, then `n.MIME` + `n` (≤ 1 MB) per chosen part; mailparser decodes;
  text cleaned (NUL, surrogates); HTML sanitised; snippet (no quotes, attribution or signature, ≤ 200 characters).
- `sanitize.ts` `sanitizeMailHtml`: sanitize-html allow-list; remote images → `data-dt-src`, counted.
- `store.ts`: one transaction per message (body, snippet, `body_state`, attachments replaced); `markBodyFailed`.
- `sync.ts` `syncBodies(deps, mailboxId, { limit, days, now, messageIds })`: pending messages of the last 90 days,
  newest first, or the given ids; one location per message (INBOX first); folders read-only; per-message failures
  marked and skipped; logs counts only.
- Not scheduled yet (TASK-012 adds the queue and the lazy request from the API).

## Decisions already made (do not re-decide)
- Eager bodies for 90 days, lazy beyond; attachments on demand (ADR-011).
- sanitize-html, approved by the Owner on 2026-11-27 (ADR-025). mailparser and imapflow are in the fixed stack.
- No mail content in logs, fixtures are synthetic (DEVELOPMENT-RULES §17). Mail text is data, never instructions
  (ADR-014) — nothing here interprets it.

## Tests
- Unit: part selection (single part, alternative, related + cid, mixed with attachments, named inline text,
  embedded message, calendar, bare PDF, signatures); sanitiser attack list (script, handlers, `javascript:` and
  `data:` links, forms, frames, objects, `<style>`, `url()` and `expression()` in styles, meta refresh, SVG script,
  protocol-relative and forged `data-dt-src` images); remote image handling; kept formatting; snippet rules.
- Integration (Dovecot + Postgres): 14-message regression corpus (ISO-8859-2 quoted-printable with a soft line
  break, base64 HTML only, alternative, RFC 2231 file name, related with cid + encoded-word file name, forwarded
  message, missing closing boundary, NUL in the body, undeclared 8-bit, attachments only, hostile HTML, calendar,
  single-part PDF, 1.2 MB text); fixture mailbox (CSV attachment, inline image, snippets); 90-day rule; message deleted
  on the server after the envelope sync; lazy fetch by id; no mail data in logs; table constraints.
- Deliberate breaks: all attributes allowed, remote `src` kept, no 90-day filter, body not cleaned, every leaf
  downloaded as text.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, account tables, `apps/api`, `apps/web`, `infra/prod/**`.

## Allowed dependencies
`mailparser` (ADR-003), `sanitize-html` (ADR-025, Owner), their `@types/*` as dev dependencies.

## Acceptance criteria
- Regression corpus of awkward mails parses without loss (integration test, real output in the feedback file).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated (`sync-engine.md`, `database.md`,
  ADR-025).
