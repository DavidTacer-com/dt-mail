# TASK-016f feedback
Status: DONE (PR to `dev`, not merged by the stream). Design review: FAIL after round 3 on one point (plain-text
measure 74 > 72 characters), fixed afterwards and proven by a counted e2e check; not re-reviewed (the loop is capped at
three rounds).

## Models used (part — tier — subagent yes/no)
- Root cause, implementation, tests, docs — high — no (lead session, stream C10).
- Design review rounds 1, 2 and 3 (a fresh reviewer each round, screenshots and documents only) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## Root cause (reproduced with a synthetic newsletter, `BRAND_NEWSLETTER` in `packages/mail-html/src/fixtures.ts`)
1. Width: `ThreadView`'s subject, `MessageCard`'s header, notice, draft row, attachments and reply bar, and `MailFrame`
   all had `max-w-[560px]`; plain text and theme-mode HTML had 31 em. At 1920 px the pane's content box is 1152 px wide,
   so 592 px stayed empty (`*-before.png`), and the 640 px newsletter was scaled down into 560 px.
2. Alt text: the `.dt-ph` CSS painted the label in `ink` at 70 % and the outline in ink at 15 % over the frame's
   background — the paper's dark ink in the light theme, whatever the mail painted behind the box. On the black band the
   label measured 1.0:1 (deliberate break below), on red about 2.6:1, on violet 1.9:1, on yellow in the dark 1.1:1
   (reviewer's pixel samples of the before shots).

## What I implemented
- Width: the 560 px caps removed from the thread (subject, header, notice, draft row, attachments, reply bar, frame); no
  wide-screen cap (ADR-047). Running text capped instead: `TEXT_MEASURE` 29 em in the frame (theme mode) and the
  plain-text `TextBody` (`max-w-[29em]`), ≤ 72 characters counted. The notice's action follows its sentence.
- Alt text: `placeholderInk(ground)` in `mail-colours.ts` (OKLab lightness search, hue trace of the ground, text aimed at
  5.2:1 with a 4.5:1 floor, outline 1.5:1, other side or white/black as fallbacks; rounded RGB checked);
  `colourPlaceholders(root, fallback)` in `mail-adapt.ts` (ground = nearest painted ancestor, composited) runs in
  `MailFrame` after the dark walk and before `matchPlaceholderOutlines`. `--dt-unzoom` keeps the label at 12 px on screen
  when a layout is scaled (review round 1). `coverScrollEdges`: the side-scroller's edge covers take the same ground
  (a mail's own white page on our paper showed two pale 32 px bands once the pane was wide).

## Files changed (path — why)
- `apps/web/app/_components/{ThreadView,MessageCard,MailFrame}.tsx` — widths, notice, placeholder colours, unzoom.
- `apps/web/app/_lib/mail-colours.ts` (+ test) — `placeholderInk`; `mail-adapt.ts` — `colourPlaceholders`,
  `coverScrollEdges`; `mail-frame.ts` (+ test) — `TEXT_MEASURE`, placeholder font with `--dt-unzoom`, cover variable.
- `apps/web/e2e/reading-width.spec.ts` (new); `mock-api.ts` (`textOverride`); `screenshots.spec.ts` (TASK-016f shots);
  `mail-body.spec.ts` — the "scaled to fit" check now runs at 1280 px on desktop (at 1440 px the full-width pane holds
  the 600 px layout unscaled, which is the point of this task).
- `packages/mail-html/src/fixtures.ts` — `BRAND_NEWSLETTER`, `BRAND_LOGOS` (synthetic, invented brand).
- Docs: ADR-047, `docs/design/DESIGN.md`, `docs/technical/web.md`, spec, this file, `docs/tasks/TASK-016f/*.png`.

## Deviations from the task (and why)
- An ADR was needed after all (ADR-047; ADR-043 went to #93 meanwhile, 044–046 are reserved by stream C8): the change supersedes ADR-034's 560 px column and ADR-039's placeholder colours.
- The text measure ends at 29 em (≤ 72 characters), not "~80ch": the reviewer held DESIGN.md's ≤ 70–72 rule
  (80ch in Source Sans is about 90 characters; 34 em was 81, 31 em 74, 30 em 73 counted).
- The outline target is 1.5:1, not AA: it is a quiet frame like Outlook's; the alt text inside carries the meaning.
- Not changed: the composer's own 560 px width (inline reply), the mobile "Novo" button over the end of a first-viewport
  shot (pre-existing; the pane has 112 px bottom padding).

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm build && pnpm --filter @dt-mail/web exec playwright test e2e/reading-width.spec.ts --trace off` → 12 passed
- `SCREENSHOTS=1 SHOT_TAG=after pnpm --filter @dt-mail/web exec playwright test screenshots -g width --trace off` → 8 passed

## Test results (real outputs, counts)
After rebasing on origin/dev (fe165e0):
```
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check → exit 0, Tests 664 passed (664)
pnpm --filter @dt-mail/web exec playwright test --trace off             → 281 passed, 119 skipped (opt-in screenshots, layout-specific)
apps/web unit (vitest app)                                              → Tests 183 passed (183)
apps/worker src/bodies (sanitiser security corpus, unit)               → Tests 31 passed (31)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. `colourPlaceholders` not called, frame back to `max-w-[560px]`, plain text `max-w-none` → desktop 6 failed:
   `Orbita on rgb(0, 0, 0) Expected: >= 4.5 Received: 1.0006680976836035`; `right edge at 1920 Expected: <= 1
   Received: 592`; plain text `Expected: <= 816 Received: 1152` → restored → `12 passed`.
2. Measure at 30 em (the reviewer's suggestion) → `Expected: <= 72 Received: 73` (counted line length) → 29 em →
   `12 passed`.

## Design review
- Round 1: FAIL. Cap: **no cap** (a cap brings the band back; the toolbar spans the pane). High: plain text ~90
  characters per line (80ch). Medium: notice action ~1300 px from its sentence at 2560; alt text ~9.6 px in the scaled
  newsletter at 1280 (4.1:1 measured); DESIGN.md stale. Low: white mail slab (documented as the mail's own ground). Fixed.
- Round 2: FAIL. High: 34 em = 81 characters. Low: DESIGN.md character count, document the 4.5 floor on red/teal. Fixed.
- Round 3: FAIL. High: 31 em = 74 characters (> 72). Scores: hierarchy 8, composition 8, typography 6, colour 8, layout
  8, components 8, responsive 7, accessibility 7, brand fit 8, fidelity-to-Outlook 8. Fixed after the round (29 em,
  counted ≤ 72 in the e2e test); **not re-reviewed**.

## NOT RUN (item — reason)
- `pnpm test:int` locally — needs Docker; the change touches no api, worker or db code; CI's `integration` job runs it.
- Real mail / the Owner's mailbox — never (manifest); synthetic fixture only. No Outlook screenshots in the repo.

## Docs updated
ADR-047, `docs/design/DESIGN.md`, `docs/technical/web.md`, spec + feedback, screenshots `docs/tasks/TASK-016f/`
(`before` = dev before this task, `after`).

## Open questions / risks
- Red (#e30613) and teal grounds allow only ~4.5:1 for any text colour: AA holds, with no margin.
- The Owner may find a narrow plain-text column at the left of a 1800 px pane sparse; the measure is one constant.
