# TASK-083 — Automatic reply (out of office)
Depends on: TASK-012 (incremental sync), TASK-019 (SMTP submission), TASK-060 (rules decide in the Inbox hook),
TASK-042 (MCP tools). ADR-091, migration 0056.
Read first: docs/00-MANIFEST.md, ADR-079, ADR-083, ADR-091, `apps/worker/src/envelopes/incremental.ts`,
`apps/worker/src/jobs/send.ts`, `apps/api/src/mcp/tools.ts`.

## Goal
Owner request 2026-12-30: "a bi lahko naredila da se autoresponder nastavi? recimo ko si odsoten, greš na dopust,
karkoli.. nastaviš autoresponder pa obkljukaš pri katerih vseh mailih želiš da pošlje, če maš več mailov dodanih...
lahko pa tudi spremeniš vsebino avtoresponderja na posamične emaile", and later "pa dodaj da lahko prek mcp ja tudi
nastaviš". A user switches on an automatic reply, optionally for a period, ticks the mailboxes that answer, and may give
a mailbox its own text; an assistant connected over MCP can read and set it too.

## Scope
Delivered as two PRs (ADR-023 size rule): **083-1 engine + API + MCP**, **083-2 web**.
### 083-1
- Migration `0056_auto_reply` (ADR-091).
- `@dt-mail/core` `auto-reply.ts`: limits, `autoReplySuppressedByHeaders`, `autoReplySkipReason`, `autoReplySubject`,
  `autoReplyWindowOpen`.
- Worker: the envelope query also fetches the suppression headers (`EnvelopeRow.autoReplySuppressed`, not stored); the
  Inbox hook queues replies (`auto-reply/queue.ts`); the `autoreply.send` job sends them (`auto-reply/send.ts`, SMTP only).
  `QueuedDecisions.away` (rules to Spam / Trash). `@dt-mail/mime` allows the `Auto-Submitted` header.
- API `GET` / `PUT /auto-reply` (`auto-reply.store.ts` shared with MCP). OpenAPI + api-client regenerated.
- MCP `get_auto_reply`, `set_auto_reply`, scope `settings.auto_reply` (default), consent text sl + en.
- Docs: ADR-091, `api.md`, `database.md`, `sync-engine.md`, `mcp.md`, this spec, feedback.
### 083-2
- Settings → "Samodejni odgovor": on/off, first and last day (optional, in the browser's time zone), subject, text, the
  mailboxes that answer (ticks), per mailbox "Drugačno besedilo" with its own subject and text; save with the api's issues
  shown at their fields.
- A bar on top of the mail list while it answers ("Samodejni odgovor je vklopljen" · Uredi · Izklopi).
- i18n sl + en; unit + e2e tests; `web.md`.

## Decisions already made (ADR-091)
- Sent by DT Mail's worker (no Sieve), once per sender per mailbox per 4 days and per period, ≤ 200 a day per mailbox,
  never to automatic / bulk / list mail, own or no-reply senders, other automatic answers, Spam or Trash by rules, mail
  older than the period start or 2 days. Plain text, `Auto-Submitted: auto-replied`, not filed in Sent, no signature.
- A new period starts when it is switched on or a text changes.

## Tests
- Worker integration against Dovecot (`apps/worker/src/auto-reply/auto-reply.int.test.ts`): once per sender, threading
  and headers, new period and the 4-day interval, every skip case, window / off / mailbox not answering / blocked sender,
  own text and `Re:` subject, never twice (started row dropped), temporary refusal retried, 5xx drops one, one real
  submission through Mailpit.
- API integration (`apps/api/src/auto-reply/auto-reply.int.test.ts`): read / save, new period, every issue, 401 / 403,
  another user's setting untouched, removed mailbox. MCP (`mcp.int.test.ts`): scope, partial update, errors.
- Unit: `packages/core/src/auto-reply.test.ts`, `packages/mime/src/build.test.ts`.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`. No new runtime dependency. No mail content in fixtures or logs.

## Acceptance
- With the reply on for a mailbox, a person writing to it gets one reply; writing again within 4 days gets none; a
  newsletter gets none.
- An MCP client with `settings.auto_reply` can switch it on for chosen mailboxes and off again.
