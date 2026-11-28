# TASK-031 — Thread and message read endpoints, change records of the sync engine
Depends on: TASK-011 (threads), TASK-010 (bodies), TASK-007 (mailboxes, principal), TASK-030a (`CapabilityUrls`).
Index row: TASK-031 (the coordinator's "thread and message endpoints"; the action endpoints #5/#6 go with TASK-013).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-006, ADR-013, ADR-022, ADR-023, ADR-025),
docs/technical/api.md, docs/technical/sync-engine.md, docs/technical/database.md, docs/tasks/TASK-011.feedback.md

## Goal
Stream C's web app (and later the native apps) can list threads per view, unified over the user's mailboxes or per
mailbox, open a thread and read a message body with remote images blocked or shown through the image proxy. Every
visible change the sync engine makes to a message, thread or folder is a change record for `GET /api/v1/sync`.

## Scope

### 1. Endpoints (`apps/api/src/mail`, shapes agreed with stream C through the coordinator)
- `GET /api/v1/threads?view=inbox|starred|drafts|sent|archive|trash|junk|folder&mailboxId&folderId&unread&limit&cursor`
  → `Page<ThreadSummary>`, order `lastMessageAt` desc, `id` desc, cursor `{lastMessageAt, id}`; no `mailboxId` =
  unified. `ThreadSummary = { id, mailboxId, subject, snippet, lastMessageAt, messageCount, unreadCount, draftCount,
  flagged, hasAttachments, participants: [{name, address, isSelf}] (senders in thread order, max 4, deduped),
  folderIds }`.
- `GET /api/v1/threads/:id` → `{ id, mailboxId, subject, folderIds, messages: MessageMeta[] }` oldest first;
  `MessageMeta = { id, threadId, from, to, cc, bcc, replyTo, sentAt, receivedAt, seen, flagged, answered, draft,
  draftId (null until TASK-018), isSelf, snippet, bodyState, hasRemoteImages, attachments: [{id, filename, mime, size,
  inline, contentId}] }`, `Addr = {name|null, address}`.
- `GET /api/v1/messages/:id/body?images=blocked|shown` → `{ state, text, html, remoteImages, truncated }`. `cid:`
  images always → `signAttachmentUrl(…, "inline")`; with `shown` remote images → `signImageUrl`; a URL that cannot be
  signed (not http/https, > 2048 characters, `CapabilityUnavailableError`) stays blocked. A pending body records a lazy
  fetch request.
- All auth-required; every query filtered by tenant and the principal's mailboxes; foreign or unknown ids → 404;
  `Cache-Control: no-store`; DTOs with explicit types; `@ApiErrors`; `pnpm api:generate`.

### 2. Change records (worker)
- `thread` and `message` upsert/delete records, plus `label` for folders, written with `recordChanges` (new bulk form of
  `recordChange`, `@dt-mail/db`) as the last step of the transaction that makes the change: threading (new messages,
  merges, aggregates), envelope batches (flags and folders of already threaded messages), bodies (stored, failed),
  location removal (UIDVALIDITY reset, folder purge), folder discovery (added, changed, missing, purged).

### 3. Migration `0012_thread_list`
- Index `threads (mailbox_id, last_message_at desc, id desc)` for the keyset order (replaces `threads_mailbox_last`).
- `messages.body_requested_at` + partial index: the API's lazy fetch request; `syncBodies` takes requested messages of
  any age first.

### 4. `@dt-mail/core`
- `rewriteMailImages(html, { remote?, cid? })`: pure string rewrite of the worker's sanitised HTML.

## Delivery (two PRs, ADR-023 size rule)
- **TASK-031-1**: §1 endpoints, §3 migration, §4 rewriter. Feedback: `TASK-031.feedback.md`.
- **TASK-031-3**: §5 draft link (coordinator, for stream A's TASK-018). Feedback: `TASK-031-3.feedback.md`.
- **TASK-031-2**: §2 change records (`recordChanges` in `@dt-mail/db`, worker writers). Independent of part 1 (no shared
  files except docs); feedback: `TASK-031-2.feedback.md`.

### 5. Draft link (TASK-031-3, coordinator 2026-11-27)
- Migration `0014_message_draft_id`: `messages.draft_id uuid null`, FK `(tenant_id, draft_id) → drafts on delete set
  null (draft_id)` (`drafts` from TASK-018-1), partial index.
- Envelope sync fetches `X-DT-Draft-Id` with `References`; a single valid UUID on a `\Draft` message sets `draft_id`
  only when a `drafts` row with that id exists for the same tenant and mailbox; `MessageMeta.draftId` reads the column;
  a changed link is a `message` change record.
- `MessageMeta.attachments[]` gets `downloadUrl` and `previewUrl` (signed, 1 h; preview only for types the content
  endpoint serves inline) — coordinator, for stream C's downloads.

## Decisions already made (do not re-decide)
- Endpoint shapes above (stream C, coordinator). Subject fallback of threading stays as in TASK-011.
- Views by folder membership of a thread's messages; the summary describes the whole thread (see ADR-027).
- No new dependencies. Action endpoints and IMAP write-back: TASK-013.

## Tests
- API integration: unified and per-mailbox lists, every view, unread filter, tie order, cursor walk and exact limits,
  invalid cursors, foreign/unknown/missing mailbox and folder, user B vs user A on every endpoint, another tenant,
  thread detail metadata, body blocked/shown/no vault key/pending/failed, 401.
- Worker integration: initial sync records every folder, thread and message; a no-op run records nothing; bodies;
  UIDVALIDITY reset; merge; folder missing and purged.
- Unit: the rewriter (escaping, entities, unknown cid, shapes it must not touch) and sanitiser output through it.
- Deliberate breaks: no tenant/mailbox scope, view without folder filter, no change records in a writer, rewriter
  escaping removed.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, account tables and stream A's endpoints, `apps/web`, `infra/prod/**`.

## Allowed dependencies
None new.

## Acceptance criteria
- The endpoints answer as above (integration tests, real output in the feedback file).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated.
