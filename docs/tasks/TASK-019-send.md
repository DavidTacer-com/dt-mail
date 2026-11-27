# TASK-019 — Send pipeline
Depends on: TASK-018 (drafts, uploads, `mail_jobs`, `@dt-mail/mime`, worker job runner)
Read first: docs/technical/api.md §Drafts and uploads, §Send; docs/technical/sync-engine.md §Mail jobs; ADR-002, ADR-005

## Goal
A user sends a draft with an undo window; the message is submitted through the mailbox's own SMTP server with its
sealed credential, filed in Sent, and the replied message gets `\Answered`.

Split:
- **019-1 (this PR):** migration `0015_outbox`, `POST /drafts/:id/send { undoSeconds: 0..30 }` → `{ outboxId, sendAt }`,
  `GET /outbox/:id`, `DELETE /outbox/:id` (undo before `sendAt`), the draft frozen while sending, per-user send rate
  limit, `outbox.send` queued in the same transaction.
- **019-2:** worker `outbox.send`: `scheduled → sending` under the row lock; MIME without Bcc and without
  `X-DT-Draft-Id` (stream B2's request), random Message-ID; SMTP submit via the server profile (nodemailer) with the
  sealed password, Bcc as envelope recipients; `smtp_accepted_at` before any later step so a retry never sends twice;
  APPEND to Sent (`\Seen`); `\Answered` on the replied message; the draft and its IMAP copy removed; retries with backoff
  (4xx), permanent failure on 5xx. Tests against the local Dovecot submission port and Mailpit only.

## Tests (019-2)
Integration against Dovecot submission + Mailpit: one submission, envelope incl. Bcc, no Bcc header and no
`X-DT-Draft-Id` on the wire, random Message-ID, threading headers, Sent copy (`\Seen`, Bcc kept), `\Answered`, draft and
Drafts copy removed, no log of addresses; cancelled → nothing sent; not due → deferred; retry after an accepted
submission → no second submission, one Sent copy; 5xx failed at once with the draft editable; 4xx retried then failed;
refused login pauses the mailbox; expired lease with no attempts → outbox failed (or sent when SMTP had accepted).
Unit: SMTP error classification without server text.

## Tests (019-1)
Integration: schedule and undo window, freeze (edit, delete, second send), undo unfreezes and cancels the job, no undo
after `sendAt` or once sending, undo range and body validation, recipients required, other users' drafts and outbox
rows (404, untouched), 401, rate limit with `Retry-After`, cancelled sends not counted, hourly window.

## Must not touch
`apps/web`; stream B's code; secrets; real mail servers.

## Allowed dependencies
None new.

## Acceptance criteria
All checks green locally and in CI; operations in the generated client; deliberate breaks and security review in the
feedback.
