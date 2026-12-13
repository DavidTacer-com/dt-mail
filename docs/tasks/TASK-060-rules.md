# TASK-060 — Rules (filters) and block sender
Depends on: TASK-012 (incremental sync), TASK-013 (flag and move write-back), TASK-013c (role folders created on use),
TASK-022 (push hook on new Inbox mail)
Read first: docs/00-MANIFEST.md, ADR-031, ADR-033, ADR-044, ADR-058, ADR-079, `apps/worker/src/envelopes/incremental.ts`,
`apps/api/src/mail/actions.service.ts`

## Goal
Part A: a user's rules act on newly arriving Inbox mail, Gmail-like: conditions (from, to/cc, subject contain; has an
attachment; all-of) and actions (move to a folder, archive, mark read, star, Spam, Trash), for one mailbox or all of them,
in order, each switchable on/off. Part B (Owner's explicit request): after marking mail as spam the user can block the
sender in one tap; mail from a blocked sender (address, or a whole domain) goes to Spam on arrival instead of the Inbox.

## Scope
Delivered as two PRs (ADR-023 size rule): **060-1 engine + API**, **060-2 web**.
### 060-1
- Migration `0049_mail_rules`: `mail_rules`, `blocked_senders`, `mail_rule_queue` (ADR-079).
- `@dt-mail/db` `rules.ts`: `ruleMatches`, `isBlocked`, `decide`, `queueRuleDecisions`, `queueRuleBackfill`,
  `applyRuleQueue`, `RULES_APPLY`.
- Worker: decision in the Inbox hook of `storeNewMail` (before the push hook; quiet mail not notified), apply after the
  batch's threading, a cycle step for leftovers, the `rules.apply` job (database only, no IMAP login).
- API `/rules` (list, create with `applyToExisting`, replace, delete, order) and `/blocked-senders` (list, block address or
  domain, unblock), own addresses refused. OpenAPI + api-client regenerated.
- Docs: ADR-079, `api.md`, `database.md`, `sync-engine.md`, this spec, feedback.
### 060-2
- Settings → "Pravila": list in order (move up/down), create / edit dialog, delete, on/off, "also apply to existing mail";
  blocked senders with remove.
- Conversation "⋯" menu: "Ustvari pravilo iz tega sporočila" (prefilled with the sender's address, the mailbox of the
  conversation).
- After "Spam": toast action "Blokiraj pošiljatelja" (one sender); after "Ni vsiljena pošta" on a blocked sender's mail:
  "Odblokiraj".
- i18n sl + en; unit + e2e tests; `web.md`.

## Decisions already made (ADR-079, feedback)
- Rules decide once per message row created in the Inbox; actions never target the Inbox (no loop); own mail and drafts
  never; blocked → Spam before rules; flags add up, first move wins.
- Sender = the first From address; spoofing limits documented in ADR-079.
- Limits: 100 rules, 1000 blocked entries per user, condition text ≤ 200 characters, backfill ≤ 1000 per mailbox.

## Tests
- Worker integration against Dovecot (`apps/worker/src/rules/rules.int.test.ts`): folder + read, archive, star, Trash,
  Spam created on use, server state checked with a second IMAP client, no second decision on later passes, moved back
  (here and by another client) not filtered again, own mail / drafts never, all-of, disabled / other mailbox rules, deleted
  folder, blocked address / domain / subdomain and no push, backfill bounded.
- API integration (`apps/api/src/rules/rules.int.test.ts`): CRUD, validation issues, limits, order, authorization (B vs A
  rows unchanged), 401 / cross-site 403, applyToExisting queueing, own address / domain refused.
- Unit `packages/db/src/rules.test.ts`. Deliberate breaks in the feedback.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`. No new runtime dependency. No mail content in fixtures or logs.

## Acceptance
- A rule created in Settings moves / flags new matching mail within the sync pass, visible in other IMAP clients.
- Marking mail as spam and choosing "Blokiraj pošiljatelja" keeps that sender's later mail out of the Inbox.
