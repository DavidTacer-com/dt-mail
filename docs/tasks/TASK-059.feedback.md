# TASK-059 feedback
Status: DONE (waiting for CI and review)

Two PRs (the whole was ~1 950 changed lines, over the ~1 500 guideline): **TASK-059** (this one: migration, api, worker,
push, docs) and **TASK-059b** (web: picker, controls, Odloženo view, e2e), which builds on it.

## Models used
Lead only (no subagents).

## Product decisions (the Owner was unavailable; Gmail-like defaults, ADR-078)
| Question | Decision | Why |
|---|---|---|
| How does snooze map to IMAP? | **Local state only** (`threads.snoozed_until`). The messages stay in INBOX on the server; DT Mail hides the conversation from its own Inbox until the wake time. Other clients (Outlook, the phone's mail app) are unaffected and keep showing it. | No folder to create on the user's server, no MOVE each way, no UID tracking across two moves, no failure path per move; nothing changes for other clients. Trade-off: snooze exists only in DT Mail. |
| Presets | Later today 18:00 (offered before 17:00 only, so it is at least an hour away); Tomorrow 08:00; This weekend Saturday 08:00 (Mon–Fri only); Next week Monday 08:00 (never today); plus "Izberi datum in čas". | Gmail's set and times. |
| Time zone | The browser's (the user's device) computes the presets and the custom time; the api receives an absolute instant. | No stored time zone needed; the server never interprets local times. |
| Limits | `until` must be in the future and at most 5 years ahead (400 otherwise). | Sanity cap, not a product limit. |
| What happens at the wake time | Snooze cleared; the conversation sorts on top of the Inbox by its wake time until newer mail; the latest non-draft message becomes **unread** (also on the server, through the normal flag write-back, as "mark unread" does); a push notification "Opomnik · <pošiljatelj>" (subject + snippet; hidden content: "Odloženi pogovor je spet v <naslov>"); live update for open tabs. | Gmail behaviour ("back to the top of the inbox"). Unread is the reminder that survives without push. |
| Conversation moved elsewhere meanwhile (by another client) | Wake only clears the snooze: no unread, no notification. | Local-only model: DT Mail does not move mail back into INBOX. |
| New mail in a snoozed conversation | Wakes it at once (a non-draft message in the Inbox received after the snooze). Its own new-mail notification is the alert. | Gmail. |
| Trash / Spam on a snoozed conversation | Ends the snooze; undo brings the snooze back with the messages. | Nothing to remind of in Trash/Junk. Archive and other moves keep it. |
| Where Snooze is offered | Inbox and Unread (row hover bar, selection bar, open conversation). In Odloženo: "Prekliči odložitev" (back to the Inbox now, on top). Not in search results, Archive, Sent, Starred, Trash, Junk. | The server copy stays in INBOX, so snooze only makes sense for Inbox mail in this model. |
| Snoozed view | "Odloženo" after "Z zvezdico" in the sidebar, no count (as Gmail), soonest wake first, each row shows its wake time. | Gmail. |
| Counts | The Inbox's unread/total (sidebar, per mailbox, app badge) leave snoozed mail out. | It is not in the Inbox list either. |
| Undo | Toast "Odloženo do <čas>" with Razveljavi (server token, as every action); unsnooze also has undo. | Consistent with ADR-031. |
| Wake precision | Worker loop every 15 s. | Precise enough for a reminder; one cheap indexed query when nothing is due. |

## What I implemented (this PR)
- Migration **0048_snooze** (expand-only): `threads.snoozed_until/snoozed_at/woke_at` (+ pair check), indexes
  `threads_snoozed`, `threads_snooze_due`, `threads_mailbox_inbox_list`; `push_events.thread_id` + kind `snooze`.
- `@dt-mail/db`: `snoozedInboxCounts`, `wakeOnNewMail`, `UndoSnoozeEntry`, column lists.
- API: `snooze`/`unsnooze` actions with `until` validation and undo; `restore` puts snooze columns back; `trash`/`spam` end a
  snooze (in their undo); `view=snoozed` (keyset by wake time); Inbox list/count without snoozed threads and sorted by
  `greatest(last_message_at, woke_at)`; `GET /views` and `GET /folders` subtract snoozed Inbox mail; `snoozedUntil` on
  summaries and thread detail. OpenAPI + api-client regenerated.
- Worker: `snooze/wake.ts` (loop every 15 s, exactly-once wake, unread + write-back, push event, change records), wired in
  `main.ts`; threading wakes on new Inbox mail; push dispatcher sends kind `snooze` at once; badge without snoozed mail.
- `@dt-mail/push`: `snoozePayload`; i18n `push.snooze.*` (sl, en).
- Web (compile only in this PR): fixtures carry `snoozedUntil: null`.
- Docs: ADR-078, `api.md`, `database.md`, `sync-engine.md`, `push.md`, task spec.

## Deviations
- Split into two PRs (size). The web UI is TASK-059b.
- The Unread view keeps its plain time order (a woken conversation is listed there by its own mail time), to keep its
  partial index; the Inbox uses the wake time.
- `mail.int.test.ts` compares the whole summary: `snoozedUntil: null` added to the expected object.
- Possible conflict: a sibling stream may also add a `push_events` kind; the later migration must keep every kind in
  `push_events_kind_check` (noted in ADR-078).

## Proof (real runs in this session)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` current; `pnpm build` ok; `pnpm test` (TASK-059 tree merged
  with dev at d1ed348): 94 files, 1183 tests passed.
- `pnpm test:int` (local Postgres + Dovecot), first run: 86 files, 830 passed, 1 failed (`mail.int.test.ts` summary shape,
  fixed: `snoozedUntil: null`); after merging dev (d1ed348): 89 files, 847 passed.
- New: `apps/api/src/mail/snooze.int.test.ts` 6 passed; `apps/worker/src/snooze/wake.int.test.ts` 6 passed (with
  `packages/db` int suites: 13 files, 86 passed).
- Deliberate breaks:
  - Wake without clearing `snoozed_until` (`update threads set woke_at = snoozed_until`): worker suite 4 failed / 2 passed —
    "two passes racing wake each conversation exactly once" `expected 6 to be 2`, "comes back once" `expected … to be null`,
    the reminder test `expected +0 to be 1`. Restored: 6 passed.
  - Inbox list without the snooze filter: api suite 2 failed / 4 passed (`expected [ …(3) ] to deeply equal [ Array(1) ]`,
    trash-undo case `expected [ Array(1) ] to deeply equal []`). Restored: 27 passed (with `mail.int.test.ts`).
- Docker Hub answered 429; images pulled from `mirror.gcr.io` and tagged locally (no repo change).

## TASK-059b (web) — what it adds
- `_lib/snooze.ts` (presets, labels, `useSnooze`, picker store), `SnoozeDialog.tsx` (native modal, presets with times, own
  date and time refusing the past), `SnoozeButton` in the row hover bar (between read state and star), the selection bar
  and the open conversation's toolbar; Odloženo view (`views` gets `snoozed` after `starred`; icon `snoozed`) with wake
  times, "Prekliči odložitev", empty-state text; "Odloženo do …" under an open snoozed conversation's subject.
- Fake api / e2e mock: `ThreadStore.snooze`, `wakeDue`, `inView` knows snooze; mock answers 400 for a past `until`.
- i18n `view.snoozed`, `done.snooze`, `done.unsnooze`, `snooze.*` (sl, en). `web.md` §Snooze.
- Merged with TASK-062 (swipe) and TASK-064 (reply reminders) from dev: the row keeps the swipe handlers and the nudge
  line; the hover bar renders through one `quickButton` with the snooze control before the star.

### Proof (web, real runs)
- After merging dev at d16ca10 (TASK-061 unsubscribe): `pnpm test` 99 files, 1211 passed; `pnpm lint`/`typecheck` clean;
  `snooze`, `swipe`, `nudges`, `unsubscribe`, `quick-actions`, `row-star`, `thread-view`, `shell` specs, desktop + mobile:
  100 passed, 54 skipped, 0 failed. Branch A alone on the same dev: `pnpm test:int` 91 files, 858 passed.
- Full desktop e2e (before the d16ca10 merge): 464 passed, 149 skipped, 1 failed — `compose.spec.ts:131` (draft autosave
  timing, untouched code); rerun alone 3 × 3 passed.
- `pnpm test` (with latest dev): 95 files, 1195 passed; `apps/web/app/_lib/snooze.test.ts` 12 passed.
- `e2e/snooze.spec.ts` desktop + mobile: 8 passed, 2 skipped (hover-only on mobile). With the sibling specs that share the
  files (`swipe`, `nudges`, `quick-actions`, `row-star`), both projects: 49 passed, 29 skipped, 0 failed.

## NOT RUN
- Web Push on a real device (cloud session); the payload is checked by decrypting it from a fake push service.
- Stack E2E (`pnpm test:e2e:stack`): release-time check.

## Open questions / risks
- Snooze is invisible to other clients (by design); a user who reads mail in Outlook too will still see snoozed mail there.
- A thread merged into another by threading loses its snooze (rare; the merge comes from new mail, which wakes it anyway).
