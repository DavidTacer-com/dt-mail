# TASK-012c — Own APPENDs show up within seconds
Depends on: TASK-012-2 (sync runner, `withMailbox`), TASK-018-2 (drafts worker), TASK-019-2 (send), TASK-013-2 (moves).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-029, ADR-031, ADR-033),
docs/technical/sync-engine.md (§Running the engine, §Mail jobs), TASK-012-2, TASK-018, TASK-019 feedback.

## Goal
First real use on prod: the Owner's mailbox had no Drafts folder. `draft.append` succeeded at 07:40:10 (the APPEND
created Drafts on the server), but folder discovery noticed the new folder only at 07:46:18, and the draft appeared in
the Drafts view about 6 minutes late (log: `mail job done … draft.append … appended`, minutes later `folders synced …
added:1`, `envelopes synced … messages:1`). A message our own job writes must reach the web within seconds.

## Scope
1. After a mail job wrote into folders — the draft copy (`draft.append`), the Sent copy (`outbox.send`), move targets
   (`writeback.moves`) — and still under the same mailbox lock and lease: folder discovery if a target folder is not
   known locally, the initial pass of a target discovered just now, then an incremental pass of the target folders
   only, so the change records reach `GET /api/v1/sync` within seconds.
2. Check and document what the APPEND path does when the role folder is missing (CREATE with the special-use
   attribute where the server has CREATE-SPECIAL-USE, else by name?).
3. Local Dovecot: a mailbox without Drafts for the test.

## Decisions already made (do not re-decide)
- IMAP is the source of truth (ADR-002); the sync stays read-only on the server; jobs run under the mailbox lock of
  the owning process (ADR-029). No new dependencies, no migration.

## Tests
- Integration against Dovecot, the worker as `main.ts` wires it and the real api on the same database: a mailbox
  without Drafts → `draft.append` → the draft is in `GET /api/v1/threads?view=drafts` within a bounded wait (6 s; the
  runner's own poll and discovery set to 10 min); the next version replaces it; a Sent copy in `view=sent`.
- Control: the same without the follow-up does not show the draft within the same wait.
- Deliberate breaks: no follow-up; no discovery of an unknown target.
- Unit: the recorder of write targets (success, refusal, throw).

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `apps/web`, `apps/api` code, `infra/prod/**`, prod and servers.

## Acceptance criteria
- The integration test passes repeatedly; both deliberate breaks fail it; all repo checks green.
- `sync-engine.md` documents the follow-up and the CREATE behaviour.
