# TASK-078 feedback — Remove the forwarded message (and a reply's quote)
Status: IN REVIEW — PR into `dev`, not merged.

## Product decisions (agent, Mode B; recorded in ADR-089)
1. **Remove the whole forwarded part, not edit it.** In-place editing of mail HTML needs an editor in the sandboxed frame,
   a second sanitising path and `cid:` mapping; removal answers "ne morem spodaj korespondence zbrisat" now. Partial
   editing can follow if the Owner asks.
2. **Confirm first** ("Priponke ostanejo, odstranite jih lahko posebej."): the removal is permanent after the next
   autosave, so there is no undo.
3. **Files stay**, inline images of the forwarded HTML go with it.
4. **Reply:** the quote was already editable after "⋯"; an × beside "⋯" now removes it in one click (Ctrl+Z undoes).

## Proof (this session)
- `pnpm lint`, `pnpm typecheck`: clean. `pnpm test`: 114 files, 1411 tests passed.
- `vitest.int.config.ts` drafts + forward: 2 files, 16 tests passed.
- Playwright `e2e/forward.spec.ts` + `e2e/quoted-history.spec.ts` (desktop + mobile): 22 passed.
