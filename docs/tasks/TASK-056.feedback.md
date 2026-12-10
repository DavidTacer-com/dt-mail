# TASK-056 feedback — Mail sent from other clients in Poslano

## Models used (part — tier — subagent yes/no)
Everything — one session, stream B17 — no subagent.

## Root cause
Poslano (`view=sent`) lists the threads with a location in the mailbox's folder with `special_use = 'sent'`, and a
mailbox could have only one such folder (unique index `folders_one_special_use`; imapflow's LIST also gives each role to
one folder: server attribute first, else alphabetical among name matches). Outlook for Mac and iPhone Mail file their
copy in their own Sent folder ("Sent Items", "Sent Messages", …). When the mailbox has another Sent folder as well — the
one the server marks `\Sent`, or the plain "Sent" DT Mail creates when it finds none (`sentFolder` in `jobs/send.ts`) —
that other folder took the role and the other client's folder stayed an ordinary folder. Its mail was synced (every
selectable folder is in the initial and the incremental pass and the 2-minute poll) but never in Poslano. DT Mail's own
copies went into the role folder, which is why they showed.

Checked and not the cause:
- Folders other than INBOX: synced in the initial pass, the incremental pass and the poll (`syncEnvelopes`,
  `syncMailboxIncremental` take every selectable, listed folder); the "only INBOX" seen earlier was a mailbox whose server
  had only INBOX (TASK-013c). Proven by the third integration test below (INBOX, Sent, Drafts, Trash, Junk, Archive).
- Something only DT Mail's copies have: `viewCondition` is folder-only; the own-copy flag is folder-based too. A copy
  another client APPENDed is listed (integration test).
- A single Sent folder without `\Sent` and with another client's name: already detected by imapflow's name table
  (first integration test passes on the old code too); the new code keeps that and adds sl/hr/de names and the
  `INBOX/`-child and flat `INBOX.` variants.

## What I implemented
- `folders/discover.ts`: `sentFolders` picks every Sent folder of a listing (server `\Sent`, top-level name matches from
  `SENT_NAMES` en/sl/hr/de + imapflow's table, directly under INBOX counts as top level, `INBOX.` in a flat name) and one
  main: the server's `\Sent` if any, else a name other than plain "Sent" first, then shallower, then by path. Others
  are secondary (`ServerFolder.specialUseSecondary`).
- Migration `0046_sent_folders`: `folders.special_use_secondary`; check `folders_secondary_sent_only`; unique index
  `folders_one_main_special_use` (main holders only) replaces `folders_one_special_use`. Expand-only; down drops
  secondaries' roles first.
- `folders/store.ts`: the new column is part of the listing; role moves include main/secondary swaps (cleared first, so
  the index never sees two main holders); a missing folder loses the flag.
- `jobs/send.ts` `sentFolder`: the main Sent folder only; without a cached one, the main one of the server's LIST by
  the same rule (no longer imapflow's alphabetical pick); creates `Sent` only when the server has no Sent folder.
- `actions.service.ts`: the un-trash target of own mail is the main Sent folder.
- Readers that take Sent as a set (Poslano, view counts, search `in:sent`, contacts, sender-name seed, own-copy flag)
  needed no change: they now include secondaries.
- No "Mapa za poslano" setting (ADR-075): every candidate is in Poslano, so a different main pick only changes where
  DT Mail files its own copy.

## Files changed (path — why)
- `apps/worker/src/folders/discover.ts` — Sent folder rules.
- `apps/worker/src/folders/store.ts` — secondary column, swaps, missing.
- `apps/worker/src/jobs/send.ts` — DT Mail files into the main Sent folder.
- `apps/api/src/mail/actions.service.ts` — un-trash target is the main Sent folder.
- `packages/db/src/migrations/0046_sent_folders.ts`, `migrations/index.ts`, `schema.ts` — column, index, types.
- Tests: `folders/discover.test.ts`, `folders/sync.int.test.ts`, `changes.int.test.ts` (new field),
  `runner/sent-folders.int.test.ts` (new), `packages/db/src/folders.int.test.ts`.
- Docs: ADR-075, `technical/sync-engine.md`, `technical/database.md`, this task's spec.

## Deviations from the task (and why)
- The test Dovecot marks every folder named "Sent" `\Sent` (per-name config), so "DT Mail's plain Sent next to Outlook's
  Sent Items, neither marked" cannot be built on it; that case is covered by the unit tests of `mapFolderList`
  (`Sent` + `Sent Items` → main `Sent Items`, `Sent` secondary). The Dovecot tests cover "Sent Items" alone without
  `\Sent`, and `Sent` (`\Sent`) next to "Sent Items" and "Sent Messages".
- No settings selector (allowed by the task: "only if needed").

## New dependencies
None.

## How to verify
- `pnpm env:up && pnpm env:seed && npx vitest run --config vitest.int.config.ts apps/worker/src/runner/sent-folders.int.test.ts`
  — 3 passed.
- `npx vitest run apps/worker/src/folders/discover.test.ts` (in `apps/worker`) — 29 passed.

## Test results (real outputs, counts)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm test`: 90 files, 1149 tests passed.
- `pnpm test:int` (full, local Dovecot + Postgres): 83 files, 804 tests; 1 failed on the first run
  (`migrate.int.test.ts`: the expected column list lacked the new column) → added to `expectedColumns` →
  `migrate.int.test.ts` 8/8 passed (up and down of every migration).
- `sent-folders.int.test.ts`: 3/3 passed (8.3 s).

## Deliberate breaks
- Secondary Sent folders disabled in `mapFolderList` (`else if (false && …)`) → `sent-folders.int.test.ts`: "a mailbox with
  'Sent' (\Sent) and further Sent folders …" failed (Poslano lacked the other clients' copies), 2 passed → restored →
  3 passed.

## NOT RUN
- Web e2e (no web change). Real mailboxes / prod: never.

## Docs updated
ADR-075; `docs/technical/sync-engine.md` (Sent folders, `sentFolder`); `docs/technical/database.md` (0046, folders row).

## Open questions / risks
- On a mailbox where DT Mail had created "Sent" and the other client uses "Sent Items", the main Sent folder moves to
  "Sent Items" at the next discovery after the release (≤ 10 minutes); DT Mail's earlier copies stay in "Sent" and stay
  in Poslano.
- A Sent folder whose name is in neither table (a user's own name) is still not found; a "Mapa za poslano" setting
  would close that (the discovery already accepts imapflow's `user` hint).
- iPhone Mail / Outlook set to keep sent mail only on the device ("On My iPhone", "On My Computer") never reach the
  server; no client can show those.
