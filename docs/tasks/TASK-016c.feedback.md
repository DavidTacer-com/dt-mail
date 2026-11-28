# TASK-016c feedback
Status: DONE (PR to `dev`, not merged by the stream).

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Design review rounds 1 and 2 (independent reviewer per round, screenshots and documents only) — high — yes.
- Code and security review (fresh context) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## Root cause
ADR-034 kept every HTML mail with its own colours on light paper in both themes ("never invert"), so in the dark theme
it showed as a light block inside the dark app; mail whose own box has no padding showed its text flush with the edge.

## What I implemented
- `_lib/mail-colours.ts` (no dependency): CSS colour parsing, sRGB ⇄ OKLab, WCAG contrast, the remap rules (near-white
  greys → app surface, other light neutral/pastel grounds just above it with their tint, strong fills kept; dark text →
  light, black → ink; text moved in lightness with hue kept to 6:1 where possible, never below 4.5:1, checked on the
  rounded RGB; light grey borders → `line`).
- `_lib/mail-adapt.ts`: `adaptMailDocument` (read all computed colours, compute in document order against the ground
  actually behind each element, write inline `!important`; merged card outlines take the ground's colour; text on a kept
  fill keeps its own colour when readable), `imageNeedsBacking` (canvas check for a dark transparent logo → soft ink tile),
  `padFlushBlocks` (12/16 px inside boxes whose text touches their edge).
- `MailFrame`: look `adapted` in the dark theme; frame hidden from a srcdoc change until its document is prepared;
  generation-stamped srcdoc (`data-dt-gen`); late or failed adaptation → original on paper; re-run on show images, theme
  switch and toggle.
- `MessageCard`: sun/moon toggle (`aria-pressed`, "Prikaži v izvirnih barvah"), dark theme + coloured mail only;
  `_lib/colour-pref.ts` remembers it per sender (hashed, max 500, try/catch). `_lib/use-app-theme.ts` shared hook.

## Files changed (path — why)
- `apps/web/app/_lib/{mail-colours,mail-adapt,colour-pref,use-app-theme}.ts` (+ tests), `mail-frame.ts` (look `adapted`).
- `apps/web/app/_components/{MailFrame,MessageCard}.tsx`; `packages/i18n/src/{sl,en}.json` (`read.colours.original`).
- `apps/web/e2e/mail-dark.spec.ts` (new), `mail-bodies.ts` (receipt, bright, flush fixtures, PNG logo), `mail-body.spec.ts`
  (dark coloured mail is adapted now), `screenshots.spec.ts` (TASK-016c shots incl. `-original`).
- Docs: ADR-036 (ADR-034's colour rule marked superseded), `docs/technical/web.md`, `docs/design/DESIGN.md`, spec, this
  file, `docs/tasks/TASK-016c/*.png`.

## Deviations from the task (and why)
- Text aims at 6:1 (AA 4.5 is the floor): design review round 1 found text on the floor read as disabled.
- Strong fills (buttons, bands) keep their colour exactly instead of a darker hue (design review: Outlook keeps them).
- Near-white grey grounds snap to the surface (zebra rows on white flatten; table rules stay) so no box edge shows.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm build && pnpm --filter @dt-mail/web exec playwright test e2e/mail-dark.spec.ts e2e/mail-body.spec.ts e2e/mail-security.spec.ts --trace off` → all pass
- `SCREENSHOTS=1 SHOT_TAG=after pnpm --filter @dt-mail/web exec playwright test screenshots -g body --trace off`

## Test results (real outputs, counts)
After merging `origin/dev` (d77be5f):
```
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check → exit 0 (Tests 421 passed)
pnpm test:int  → Test Files 38 passed (38), Tests 357 passed (357)
pnpm test:e2e  → 176 passed, 72 skipped (layout-specific and opt-in screenshot specs)
mail-dark + mail-body + mail-security --repeat-each 4 → 180 passed (before the merge, after the race fix)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Frame not hidden while a new document comes (layout effect removed) → `✘ dark theme adapts an order confirmation…`,
   `✘ show images re-adapts…` (`Expected: 0 Received: 1` flash frames) → restored → passed.
2. Contrast floor lowered (`min = 1.5`) → `✘ dark theme adapts a promotion…` (`lowest contrast: "Na razprodajo" 1.50`),
   `✘ …plain business mail` ("Potrdi termin" 2.89); unit tests 2 failed → restored → passed.

## Review round 1
Code review (fresh context): colour math holds (20 000 random pairs, min 4.5000004 on rounded output), ADR-028 intact.
- High: srcdoc race — the passive effect could capture the already-committed new document as "stale"; it was then never
  prepared and revealed unadapted after 3 s (reproduced 3/40) → generation-stamped srcdoc, only the current generation is
  prepared; e2e "theme switch while the body arrives" (4 iterations per test).
- Medium: timeout revealed unprepared content → adapted bodies fall back to paper; polling continues for theme/paper.
- Low: reveal in `finally`; toggle hidden after a failed adaptation; adaptation results kept per document (image backing
  survives an effect re-run); padding reads before writes; `disposed` guard for late font measures; hash wording softened
  (not plain text, but guessable); ground-model limit (DOM ancestors) recorded in ADR-036. Not changed: sibling cards of
  the same sender follow the toggle only when reopened (per-message by spec); no unit tests for the DOM walk (covered by
  e2e on real Chromium).

Design review round 1: FAIL (near-surface bands and card outline; tight logo sticker; mustard yellow button; dim text on
the 4.5 floor; toggle overhang; cream ring around padded white block; wide-table cells pre-existing) → all fixed except
the pre-existing wide-table cells (uncoloured mail, out of scope).
Design review round 2: **PASS** (hierarchy 8, composition 8, typography 7, colour 8, layout 8, components 8,
responsive 7, accessibility 8, brand fit 8). Its Medium note (label on the kept yellow button lightened) was fixed; Low
notes left: a 1 px seam at the frame's top edge on mobile (fractional DPR), light-theme flush mail now shows as a padded
white box on cream.

## NOT RUN (item — reason)
- Real mail / the Owner's mailbox — never (manifest); synthetic fixtures only.

## Docs updated
ADR-036, ADR-034 (colour rule marked superseded), `docs/technical/web.md`, `docs/design/DESIGN.md`, spec + feedback,
screenshots `docs/tasks/TASK-016c/` (`before` = prod, `after`, `original` = toggle pressed).

## Open questions / risks
- Brand shades change in the dark theme by design; the toggle shows the originals.
- Text moved over another box by negative margins is checked against its DOM ancestors' ground.
