# TASK-064 feedback
Status: DONE (waiting for CI)

## Models used
Lead only (no subagents).

## What I implemented
- Migration `0052_reply_nudges`: `users.nudge_days` (0/2/3/5/7, default 3) and `reply_nudges` (one row per judged own sent
  message; `active` / `skipped`+reason / `dismissed` / `cleared`; ids, times and a reason code only).
- `@dt-mail/db` `reply-nudges.ts`: `nudgeCandidates` (bounded, indexed window N … N+2 days), `storeNudgeVerdicts`,
  `clearStaleNudges`, `dismissNudges`, `nudgeGone` (shared read-time check).
- `@dt-mail/core` `nudges.ts`: `nudgeSkipReason` (self, no_reply, bulk, automatic) on the envelope.
- Worker `startNudges` every 5 min on every worker, at most 10 × 500 candidates per pass, log `reply nudges` with counts.
- API `NudgesModule`: list, dismissal, settings; `archive`/`trash`/`spam`/`move` dismiss the threads' reminders.
- Web: reminded conversations on top of the Inbox with `NudgeLine` (Opomni = reply all to the reminded message, Opusti),
  optimistic updates from thread actions, Settings → "Opomniki za odgovor"; fake api and e2e mock serve reminders.

## Product decisions (Owner unavailable; Gmail-like defaults, ADR-082)
| Question | Decision |
|---|---|
| Default | On, 3 days; choices Izklopljeno / 2 / 3 / 5 / 7 dni |
| Where shown | On top of the Inbox only (not Unread, Sent, other views, search), each conversation once |
| Copy | "Poslano pred 3 dnevi. Odgovora še ni." · buttons **Opomni** / **Opusti** (en: "Sent 3 days ago. No reply yet." · Follow up / Dismiss) |
| Follow up | Reply all to the user's own reminded message (its To and Cc, own addresses removed), quote and threading as a normal reply |
| Mailings | More than 10 recipients (To+Cc+Bcc without own addresses) = not reminded |
| Automatic mail | Subject of an automatic answer, or an answer to a no-reply/mailer sender (no headers are stored) |
| Archive / delete / spam / move | Close the reminder (it would otherwise stay on top, archive leaves the Sent copy); undo does not bring it back |
| Lifetime | Gone after 14 days without action |
| Late worker | Messages more than 2 days past due are never reminded (no flood when the feature starts or after an outage) |
| Push notification | None by default (a reminder is not new mail) |
| Composer opt-in per message | Not built (Gmail has none; the setting covers it) |

## Proof
```
pnpm lint            → eslint . --max-warnings=0 (clean)
pnpm typecheck       → all packages Done
pnpm test            → Test Files 93 passed (93), Tests 1171 passed (1171)
vitest int packages/db/src/reply-nudges.int.test.ts      → 8 passed
vitest int apps/worker/src/nudges                        → 2 passed
vitest int apps/api/src/nudges                           → 6 passed
playwright e2e/nudges.spec.ts (desktop + mobile)         → 11 passed, 1 skipped (archive by hover bar: desktop only)
```

## Deviations / notes
- The web `ThreadAction` has no `move` (the assistant's `moveThreads` is its own call), so the optimistic drop covers
  archive, delete and spam; a move is reflected by the refetch that follows (the api dismisses it).
- Fixture threads never end with an own message, so the e2e "Opomni" replies to the fixture's last message (its sender);
  the api integration test covers the real own-message case, `replyInit` covers own-message recipients (TASK-016g).
- Docker Hub answered 429 in this session; images were pulled through `mirror.gcr.io` and tagged locally (no repo change).
