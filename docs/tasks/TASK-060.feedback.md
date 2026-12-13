# TASK-060 — Feedback (rules and block sender)
Model tier: high (lead, all parts). Owner unavailable: product decisions below are the agent's (Gmail-like defaults).

## Product decisions (Owner unavailable, recorded here and in ADR-079)
1. **Where rules run:** in DT Mail's worker on new Inbox mail, not Sieve on the server (not every server offers it; no new
   dependency). Results are written to IMAP like the user's own actions, so other clients see them.
2. **Conditions:** from / to-or-cc / subject "contains" (case-insensitive, over name and address, so `@domain` works) and
   "has attachment"; all-of; at least one. No body conditions (bodies are fetched after the envelope).
3. **Actions:** mark read, star, and at most one move (archive, Spam, Trash, a folder). Several rules may match: flags add
   up, the first rule (in the user's order) with a move decides it — Gmail applies every matching filter as well.
4. **Scope:** a rule is for one mailbox or for all of the user's mailboxes; a folder move needs one mailbox.
5. **Once only:** decided when the message's row is created in the Inbox; mail moved back to the Inbox is not filtered again
   (prevents loops and respects the user's correction). "Also apply to existing mail" on create: newest ≤ 1000 per mailbox.
6. **Block sender (Owner's request):** low friction — the "Spam" toast gets a "Blokiraj pošiljatelja" button when the
   selection has exactly one sender (no extra dialog; the toast already offers undo of the move). "Ni vsiljena pošta" on a
   blocked sender's mail turns its toast into "Odblokiraj". Block = that From address; a whole domain is available in the
   API (`wholeDomain`) and listed in Settings, not offered in the toast (too broad for one tap). Existing mail from the
   sender is not moved (Gmail: "future messages").
7. **Never the user's own addresses:** not blockable (API 400), never filtered or blocked on arrival even if listed.
8. **Spoofing:** the From header is the sender's choice; blocking is a convenience, not security. Copy in Settings says so.
9. **Limits:** 100 rules, 1000 blocked entries, condition text ≤ 200 characters.
10. **Notifications:** mail a rule moves out of the Inbox or marks read, and blocked mail, gets no push.

## Split
- 060-1 (this PR): migration 0049, `@dt-mail/db` rules engine, worker hook / step / `rules.apply` job, API, OpenAPI +
  api-client, integration and unit tests, ADR-079, docs.
- 060-2 (next PR, stacked): web Settings → Pravila, message menu entry, spam/not-spam toasts, i18n, unit + e2e.

## Proof (060-1)
Local, 2026-12-13, Docker Dovecot + Postgres (`pnpm env:up`):
```
pnpm build                      → exit 0
pnpm typecheck / pnpm lint      → no errors, 0 warnings
pnpm test (unit)                → Test Files 92 passed (92), Tests 1164 passed (1164), 9.24s
pnpm test:int (all)             → Test Files 86 passed (86), Tests 836 passed (836), 384.46s
vitest int apps/worker/src/rules apps/api/src/rules → Test Files 2 passed (2), Tests 17 passed (17), 7.33s
vitest packages/db/src/rules.test.ts → Tests 5 passed (5)
pnpm api:generate               → openapi.json + schema.ts regenerated (CI `api:check`)
```
The worker suite was run 3 times in a row: 7/7 each time (one ordering flake found and fixed on the way: appends in the same
second tied on INTERNALDATE; the backfill test now appends with explicit dates).

### Deliberate breaks
1. `decide` without the own-address guard → unit `own mail never; blocked goes to Spam before any rule` fails, and in
   Dovecot `never acts on the user's own mail or drafts…` and the blocked-senders test fail (2 failed | 5 passed). Restored:
   all pass.
2. `applyRuleQueue` acting on a message that is no longer in the Inbox (inbox check removed, move taken from any location)
   → `a decision for mail the user moved out of the Inbox before it was applied does nothing` fails
   (`- "r6-old": "Archive"`, `+ "r6-old": "Trash \Seen"`). Restored: 8/8.
3. `RulesService.update` without the `user_id` filter → `authorization: B cannot read, change, reorder or delete A's
   rules…` fails (1 failed | 8 passed). Restored: 9/9.

## 060-2 (web)
Decisions: the rules live in the Settings dialog as a section "Pravila" (the app has one settings dialog, no pages); the
form is inline under the list; order changes with up/down buttons (keyboard and touch friendly, no drag library); the
on/off switch is optimistic. "Ustvari pravilo iz tega sporočila" is in the per-message "⋮" panel (where reply all and
forward are), only on received mail. The spam toast offers "Blokiraj pošiljatelja" only for exactly one sender (a bulk
selection of several senders gets no offer — blocking many in one tap is too easy to regret).

### Proof (060-2), local 2026-12-13
```
vitest apps/web (unit)                 → Tests 426 passed (426); _lib/rules.test.ts 7 passed
playwright e2e/rules.spec.ts           → 6 passed (desktop + mobile)
playwright (whole web suite)           → 814 passed, 397 skipped (shots/stack), 1 failed: signature.spec.ts:97 [mobile]
signature.spec.ts:97 [mobile] on plain origin/dev (web changes stashed), --repeat-each 6 → 5 failed, 1 passed:
  a flake of this environment that exists without TASK-060 (CI's e2e on #212 passed); not touched here.
pnpm lint / typecheck                  → clean
```
Deliberate break: the spam toast without "Blokiraj pošiljatelja" (`… && Math.random() < 0`) → `Spam offers Blokiraj
pošiljatelja…` fails (locator.click timeout). Restored: 6/6.
Screenshots (`SHOTS_DIR=… e2e/rules-shots.spec.ts`): `docs/tasks/TASK-060/rules-{desktop,phone}-{light,dark}.png`. The
first phone shot squeezed the rule text beside the buttons; the buttons now take their own line below 768 px.
