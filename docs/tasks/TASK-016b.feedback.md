# TASK-016b feedback
Status: DONE (PR to `dev`, not merged by the stream).

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Code and security review (fresh context) — high — yes.
- Design review rounds 1 and 2 (independent reviewer per round, screenshots only) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## Root cause
The frame was at most 560 px wide; a usual 600 px newsletter table overflowed sideways, the horizontal scrollbar took
height and forced a vertical one. ADR-028 also put every HTML mail on a light bordered sheet, also in dark mode.

## What I implemented
- `MailFrame`: no border/radius/shadow, 560 px message column; height = the `#dt-mail` wrapper (ResizeObserver +
  capturing image `load`; wrapper grown to its scroll height so a mail's own `height`/negative margins cannot clip),
  cap 20 000 px and only then inner scroll; theme followed live from `<html data-theme>`.
- `mail-frame.ts`: `prepareMailHtml` (links normalised as before, outermost non-floating tables wrapped in their own
  sideways scroller with an edge shadow + thin scrollbar, colour detection on the parsed elements), `hasOwnColours`
  (markup net), `mailLook` (theme vs paper; only hex colours reach the frame CSS), `fitScale` (fixed layouts on paper
  scaled to the column, ≥ 0.5), `appFontFaces` (our Literata `@font-face` rules with absolute same-origin URLs),
  `mailSrcdoc` (wrapper, overflow rules, 31 em measure for uncoloured mail, light backing for images in dark theme mode,
  blocked images hidden even when the mail sets `display` inline). Sandbox and CSP unchanged (ADR-028).
- `MessageCard` plain-text body measure 35 em → 31 em (DESIGN.md).

## Files changed (path — why)
- `apps/web/app/_components/{MailFrame,MessageCard}.tsx`, `apps/web/app/_lib/{mail-frame.ts,mail-frame.test.ts}`.
- `apps/web/e2e/{mail-body.spec.ts,mail-bodies.ts}` (new), `e2e/mock-api.ts` (`htmlOverride` per image state,
  `imageDelayMs`), `e2e/screenshots.spec.ts` (body screenshots, `SHOT_TAG=before|after`).
- Docs: ADR-034, `docs/technical/web.md`, `docs/design/DESIGN.md`, spec, this file, `docs/tasks/TASK-016b/*.png`.

## Deviations from the task (and why)
- Paper sits in the 560 px message column (not the full pane width): design review round 1 asked for edges aligned
  with the header column; wider fixed layouts are scaled to fit there, as mail apps do.
- Dark-theme paper has no padding band (design review round 1: nested light frames read as a widget).

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm build && pnpm --filter @dt-mail/web exec playwright test e2e/mail-body.spec.ts e2e/mail-security.spec.ts --trace off`
- `SCREENSHOTS=1 SHOT_TAG=after pnpm --filter @dt-mail/web exec playwright test screenshots -g body --trace off`

## Test results (real outputs, counts)
Run on 7decd64 (code as in the PR; later commits are docs only):
```
pnpm lint      → exit 0
pnpm typecheck → exit 0
pnpm test      → exit 0 (web: 54 unit tests in _lib, mail-frame.test.ts 8)
pnpm build     → exit 0
pnpm api:check → openapi.json and src/schema.ts are current
pnpm test:int  → Test Files 35 passed (35), Tests 323 passed (323)
pnpm test:e2e  → 148 passed, 60 skipped (layout-specific and opt-in screenshot specs)
mail-body.spec.ts --repeat-each 5 → 55 passed (before the clipping/cap tests were added)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. ResizeObserver and image listener removed (measure on load only) → `✘ height follows the content when the width
   changes` (`Expected: true Received: false`) → restored → passed. Note: the image test alone cannot catch this, since
   images delay the frame's `load` event.
2. Card look back (`max-w-[560px] rounded-control border`) → 5 of 6 desktop tests fail (`Expected: <= 0 Received: 2`)
   → restored → passed.
3. Table scroller not applied → `✘ a wide table scrolls sideways by itself` (`Expected length: 1 Received length: 0`)
   → restored → passed.
4. Colour detection forced to paper → `✘ uncoloured mail reads in the app theme…`, `✘ the app theme switch…`
   (`Expected: "rgb(29, 28, 24)" Received: "rgb(251, 249, 244)"`) → restored → passed.
5. Wrapper not grown to its scroll height → `✘ text after a fixed height / a negative margin / a fixed height on paper
   is not cut off` → restored → passed.
The first assertion for 5 (`toBeInViewport` after `scrollIntoViewIfNeeded`) passed even when broken — it scrolled the
overflow-hidden wrapper — and was replaced by a geometric check.

## Review round 1
Code review (fresh context): no security regression (sandbox, CSP, referrer identical; hex guard; re-parse in
`prepareMailHtml` cannot create links). Findings: 1 Medium, 5 Low.
1. Medium — inline `height`/negative margins clipped text (overflow hidden) → wrapper grown to its scroll height; tests.
2. Low — `vh` heights grow the frame to the cap (pre-existing; sanitiser allows `vh`) → not fixed here (sanitiser is
   `@dt-mail/mail-html`); recorded in ADR-034, follow-up suggested.
3. Low — regex colour detection could miss a colour after a raw `>` in an attribute (older browsers) → detection on the
   parsed elements, regex kept as a second net.
4. Low — transparent dark images vanish on dark theme → light backing for images in dark theme mode.
5. Low — floated outermost tables stacked by the wrapper → floats not wrapped. `overflow-wrap: break-word` kept (long
   URLs in table cells scroll inside the table box instead of squeezing every column).
6. Low — tests: added clipping and cap tests.

Design review round 1: FAIL (newsletter cut off on phones; fallback serif and ~80-character lines; no scroll cue on the
wide table; paper wider than the header column; nested light band in dark mode; "Novo" covers text mid-scroll) → fixed:
fit-to-column scaling, Literata in the frame at 31 em, edge shadow + thin scrollbar, paper in the 560 px column, no
band. "Novo" kept (app-wide pattern; the pane's bottom padding keeps the end of a mail clear).
Design review round 2: **PASS** (hierarchy 8, composition 8, typography 7, colour 8, layout 8, components 7,
responsive 8, accessibility 7, brand fit 8; all round-1 changes done). Non-blocking notes for a follow-up: tables in
uncoloured mail inherit 17 px reading type (cramped headers); scaled newsletters on phones read at ≈ 9–10 px (pinch
zoom works); dark-mode table cue could be stronger.

## NOT RUN (item — reason)
- Real-server run against the Owner's mailbox — never against real mail (manifest); fixtures shaped like sanitiser output.

## Docs updated
ADR-034 (refines ADR-028; ADR-028's light-page line marked superseded), `docs/technical/web.md`, `docs/design/DESIGN.md`,
spec + feedback, screenshots in `docs/tasks/TASK-016b/`.

## Open questions / risks
- Mixed mail (one coloured word) shows on paper in dark mode — the safe side.
- Bodies with `vh` heights: up to 20 000 px of blank space until the sanitiser drops viewport units.
