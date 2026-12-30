# TASK-083 feedback

## Models used (part — tier — subagent yes/no)
All parts — high — no.

## What I implemented (083-1)
- Migration 0056 (`auto_reply_settings`, `auto_reply_mailboxes`, `auto_reply_queue`, `auto_reply_sent`), ADR-091.
- `@dt-mail/core` `auto-reply.ts` (header suppression, skip reasons, subject, window, limits).
- Worker: suppression headers in the envelope fetch (`EnvelopeRow.autoReplySuppressed`, not stored), the store hook
  passes them, `queueAutoReplies` in the Inbox hook after rules (`QueuedDecisions.away`), `autoreply.send` job
  (`runAutoReplyJob`, SMTP only, at most once, once per sender per 4 days and per period, 200 a day).
- `@dt-mail/mime`: `Auto-Submitted` allowed as an extra header.
- API `GET`/`PUT /auto-reply` (`auto-reply.store.ts`), OpenAPI and api-client regenerated.
- MCP `get_auto_reply`, `set_auto_reply`, scope `settings.auto_reply` (default), consent text sl/en.

## What I implemented (083-2, web)
- Settings → Samodejni odgovor (`AutoReplySection.tsx`, `_lib/auto-reply.ts`), the bar on top of the list
  (`AutoReplyBar`, Uredi / Izklopi), `MailApi.autoReply` / `setAutoReply` (live, fake), e2e mock, i18n sl + en, `web.md`.
- Tests: `_lib/auto-reply.test.ts` (4), `e2e/auto-reply.spec.ts` (2 × desktop/mobile); with settings-layout, rules,
  nudges and shell specs: 56 passed, 30 skipped.

## Deviations from the task (and why)
- The Owner asked for MCP after the start ("dodaj da lahko prek mcp ja tudi nastaviš"); it is in 083-1.
- Product choices made without the Owner (Gmail-like): 4-day interval, no Sent copy, no signature, plain text, a new
  period on any text change, no reply to mail older than 2 days, Bcc/alias mail is answered. Recorded in ADR-091.
- A new MCP scope instead of widening `settings.signature`: the reply sends mail to third parties, so it gets its own
  consent; an already connected app (Claude) has to be connected again to see the tools.

## New dependencies
None.

## How to verify
- `pnpm test:int` — worker `auto-reply.int.test.ts` (6), api `auto-reply.int.test.ts` (5), MCP test (+1).
- Locally: switch it on with `PUT /api/v1/auto-reply`, append a message to the Inbox in Dovecot from another address,
  run the worker: Mailpit shows one reply with `Auto-Submitted: auto-replied`.

## Test results (real outputs, counts)
- `pnpm test:int`: Test Files 103 passed (103), Tests 945 passed (945).
- `pnpm test`: Tests 1430 passed (+ mime 7). `pnpm lint`, `pnpm typecheck` clean.

## Deliberate breaks
- Removed the "started row is dropped" line in `send.ts` → `never twice …` failed (`expected … length of 3 but got 4`)
  → restored → 6 passed.

## NOT RUN
- Against a live DataVallis / Domenca mailbox (never in tests).

## Docs updated
ADR-091, `api.md`, `database.md`, `sync-engine.md`, `mcp.md`, spec.

## Open questions / risks
- A server-side vacation responder on the same mailbox would answer as well; the user should use one.
- Replies need the worker and a synced mailbox; a paused mailbox answers nothing until the next sign-in.
