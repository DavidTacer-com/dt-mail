# TASK-058 feedback
Status: DONE (waiting for CI)

## Models used
Lead only (no subagents).

## Verdict per hypothesis
| # | Hypothesis | Verdict | Evidence |
|---|---|---|---|
| 1 | Web auto mark-read re-fires while the thread is open | **Real cause** | `e2e/mark-read.spec.ts` "a message that arrives while the conversation is open stays unread" fails against the old `ThreadView` (the new message is read: row loses `data-unread`) and passes with the fix |
| 2 | Server `markRead` reads the whole conversation | **Real (amplifier of 1)** | `onThreads` took every message of the thread; now `messageIds` scopes it (`actions.int.test.ts`) |
| 3 | Automatic thread opening | **Real for auto-advance** (side by side, after archive/delete the next conversation opened and was read at once). Not: arrows, click, search (no auto-select), notification tap, reload | e2e "the conversation opened after an action stays unread until the reader does something in it", "archiving the conversation that opened by itself does not read it" fail against the old code |
| 4 | IMAP background fetches set `\Seen` | **Not a cause** | imapflow 2.12.2 `dist/cjs/commands/fetch.js` `setBodyPeek` → `BODY.PEEK`/`BINARY.PEEK` for `source`, `headers`, `bodyParts`; `download.js` goes through `fetchOne` with `bodyParts`. All background paths SELECT read-only (EXAMINE). Dovecot integration tests below |
| 5 | MCP read tools, AI summary, push snippet | **Not a cause** | No `applyLocalFlagChanges` / write-back outside the action service and the worker's own revert; `mcp.int.test.ts` asserts seen stays false and nothing is queued |

Remaining ways mail becomes read, all explicit: opening it in DT Mail, "Označi kot prebrano" (row, bulk, all in view), the
assistant's confirmed proposal, and other mail clients on the same mailbox (synced from the server, as intended).

## What I implemented
- API: `markRead` with optional `messageIds` (other actions 400 `only_mark_read`); OpenAPI client regenerated.
- Web: `_lib/mark-read.ts`; `ThreadView` marks the unread messages shown at open, once, only while the page is visible;
  an auto-opened conversation (`useListOrder.autoOpened`, set by the shell's advance) only after a pointer/key/wheel/touch/
  scroll in its content. "Prikaži cel pogovor" marks what it then shows.
- Fixtures/mock: `ThreadStore.readMessages`, `ThreadStore.arrive`; mock forwards `messageIds`.
- ADR-077, `api.md`, `web.md`, spec. No migration, no new dependency.

## Deviations
- One-message view (TASK-051) now reads only that message, not the whole conversation (ADR-077 amends TASK-051).
- `quick-actions.spec.ts` asserted the old rule (the auto-opened next thread is read at once); updated to the new rule.

## Proof (real runs in this session)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` current; `pnpm test`: 91 files, 1159 tests passed.
- `pnpm test:int` (local Postgres + Dovecot): 84 files, 819 tests passed.
- `playwright test --project desktop` (full): 453 passed, 143 skipped, 1 failed (`quick-actions` old-rule assertion, updated);
  then `quick-actions`, `mark-read`, `open-next`, `list-keys`, `unread-sticky`, `threads-in-list` (desktop + mobile): 80
  passed, 48 skipped. Full mobile project not run locally (CI runs its subset).
- Deliberate breaks:
  - old `ThreadView` restored: `mark-read.spec.ts` desktop 4 failed / 1 passed (arrows case passes either way); "arrives"
    case alone (with the `messageIds` assertion disabled): fails on `data-unread` of the row (the new message was read).
  - service ignores `messageIds`: "markRead with messageIds reads only those messages" fails.
  - `messageFlagsAdd(\Seen)` added in a read-only SELECT: tests still pass (EXAMINE refuses the STORE, a second layer);
    with the SELECT made read-write too: body fetch → forward test fails (`expected ['$HasAttachment','\Seen'] to not
    include '\Seen'`), forward download → same, api part download → attachments test fails. All restored.
- Docker Hub answered 429; images pulled from `mirror.gcr.io` and tagged locally (no repo change).
