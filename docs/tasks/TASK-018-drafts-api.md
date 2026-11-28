# TASK-018-API — Drafts and uploads for the composer
Depends on: TASK-007 (accounts), TASK-009/010 (messages), TASK-030c (sanitised types, filename rules)
Read first: docs/technical/api.md, docs/technical/sync-engine.md §Mail jobs, ADR-002, ADR-013, ADR-025

## Goal
Stream C's composer can create, autosave and delete drafts and attach files through `/api/v1`; every draft reaches the
mailbox's IMAP Drafts folder (IMAP is the source of truth), without IMAP work in the request path.

Split (coordinator decision 2026-11-27, option 1 with a transactional outbox):
- **018-1 (this PR):** migration `0013_drafts` (`drafts`, `uploads`, `mail_jobs`), endpoints, jobs queued in the
  transaction of the draft write, sanitiser shared as `@dt-mail/mail-html`.
- **018-2:** `@dt-mail/mime` (nodemailer MailComposer, shared with TASK-019) and the worker consumer for `draft.append`
  (APPEND with `\Draft` and `X-DT-Draft-Id`, then remove older copies found by that header) and `draft.remove`.
  Stream B2 sets `messages.draft_id` from the header in envelope sync (TASK-031).

## Scope (018-1)
- `GET /drafts/:id`, `POST /drafts`, `PUT /drafts/:id` (409 on a stale `version`), `DELETE /drafts/:id` → 204,
  `POST /uploads` (multipart, one file, 25 MB cap → `validation_failed`).
- Every reference checked against the caller; HTML sanitised server-side (ADR-025).
- `mail_jobs` generic (stream B2 reuses it for write-backs), documented in `sync-engine.md`.

## Decisions already made (do not re-decide)
Uploads as `bytea` in Postgres for the beta, 25 MB (coordinator). The api never writes IMAP in a request (coordinator).

## Tests
Integration: full draft lifecycle, sanitised HTML, version conflict, job merging (queued vs running), mailbox move,
authorization for draft, mailbox, message and upload ids, validation (addresses, header injection, sizes, unknown
fields, the 5 MB JSON limit), uploads (name cleaning, too large, missing, two files, 401, quota). Unit: filename
cleaning, sanitiser `keep` option.

## Scope (018-2)
- `@dt-mail/mime`: `buildMessage` (nodemailer MailComposer, no file/URL access, line breaks refused in every header
  value, Bcc kept only for drafts), `draftMessageId`.
- Worker `jobs/`: claim/complete/retry/defer over `mail_jobs`, heartbeat and lease, runner loop; `draft.append` /
  `draft.remove` (exact copies only, older copies only, UIDPLUS-aware delete); `DbMailboxDirectory`; runner started by
  `main.ts` when the worker has a database and the vault key.
- Tests (018-2): unit — MIME round trip, Bcc, injection refused, Drafts folder discovery without one; integration
  against Dovecot — append/update/remove, threading headers, mailbox move, one running job per mailbox, lease, retry
  and failure, deferral of a paused mailbox, refused password pauses the mailbox, exact-copy matching, a newer copy
  made meanwhile survives, merge resets retry state.

## Must not touch
`apps/web`; stream B's sync code (the sanitiser file becomes a re-export only); secrets.

## Allowed dependencies
None new (`@nestjs/platform-express`'s `FileInterceptor` uses its own multer).

## Acceptance criteria
All checks green locally and in CI; operations in the generated client; deliberate breaks and security review in the
feedback.
