# TASK-018g feedback — hotfix: opening a reply never stores a draft
Status: DONE (Built). No migration, no ADR. Model tier: stream B9 lead, high tier, no subagents. Synthetic fixtures only.

## Confirmed cause
Probe spec on the dev build (mock api): fixture conversation "Kosilo naslednji teden?", "Odgovori", wait 2.5 s, Escape →
`[["POST","\n\n\n\nDne 18. nov. 2026, 23:36 je Marko Je",0]]` on desktop and mobile. Instrumented `useDraftSave`:
`CHANGE NO-START "<p></p><blockquote><p>Dne … je Marko Jereb napisal:</p>…</blockquote><p></p>"` with the stack
`Object.change ← onChange ← Object.onUpdate ← dispatchTransaction`, then `START dirty=true`. TipTap's creation-time
normalisation was reported as an edit before the start was recorded. The same probe on "Ponudba …" (quote not last in the
body after normalisation) wrote nothing, which is why TASK-018f's first e2e did not catch it.

## What I implemented
`RichEditor` ignores `onUpdate` before `onCreate`; `useDraftSave.start` clears `dirty`. Regression e2e; one existing test
that asserted the bug now types before expecting a save.

## Test results (this session, 2026-12-01)
- `pnpm lint` clean, `pnpm typecheck` clean, `pnpm test` → `Test Files 78 passed (78)`, `Tests 950 passed (950)`.
- Web e2e `message-actions`, `compose`, `ai-assist`, `send`, `forward` (desktop + mobile): `93 passed`, 2 failed — the
  existing test that expected the untouched autosave; after the fix of that test `message-actions.spec.ts` → `13 passed`.

## Deliberate break
Both source changes reverted → `✘ opening a reply stores nothing until the user writes …` (`Expected - 1 / Received + 37`:
a POST) → restored → `1 passed`.

## Relation to PR #150 (TASK-018f)
#150 (server: drafts never move a thread, backfill; composer: an unchanged fresh window is never stored and is discarded on
close) also stops this draft (its `unchanged` check), but this is the root fix and can ship alone as a hotfix. The two PRs
touch different files.

## Docs updated
`docs/technical/web.md` (§Composer), this spec.
