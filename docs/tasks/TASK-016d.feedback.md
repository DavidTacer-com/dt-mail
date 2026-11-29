# TASK-016d feedback
Status: DONE (PR to `dev`, not merged by the stream).

## Models used (part — tier — subagent yes/no)
- Root cause, implementation, tests, docs — high — no (lead session, stream C6).
- Design review rounds 1, 2 and 3 (a fresh reviewer each round, screenshots and documents only) — high — yes.

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## Root cause (reproduced with synthetic fixtures, `packages/mail-html/src/fixtures.ts`)
1. Preheader: the sanitiser's style allow-list had no `overflow`, `opacity`, `visibility`, `mso-hide` or `max-height`, so
   a typical preheader (`overflow:hidden; visibility:hidden; opacity:0; width:0; max-height:0 …`) kept only `width:0` and
   transparent text. The frame's `overflow-wrap: break-word` then wrapped it one letter per line into a tall column (the
   "before" mobile shot: about 800 px of empty column before the mail; visible letters in the dark theme).
2. Borders: border side longhands and per-corner radii were not on the allow-list; in the dark theme ADR-036 painted a
   card's light grey frame in the card's ground on purpose. Blocked images were `display: none`, so their boxes
   collapsed.
3. Font: any style value over 200 characters was dropped — the usual system font stack is longer, so the mail's font was
   lost; `<body>` (often carrying the font and background) was discarded; the frame's default was Literata; stacks such as
   `Helvetica, Arial` without a generic family fall back to the browser's serif on machines without those fonts.

## What I implemented
- `@dt-mail/mail-html`: `hidden.ts` (`isHiddenStyle`, `parseStyle`, no dependencies, subpath export `./hidden`); the
  sanitiser reduces a hidden element's style to exactly `display: none` (decided on the raw style in a `*` transform;
  the text stays so TASK-011b's snippet builder still finds the preheader in stored HTML), turns `<body>` into a `<div>`, keeps border longhands and corner radii, accepts font stacks up to 600
  characters of family names only, adds a generic family (`withGenericFamily`). `fixtures.ts` (subpath `./fixtures`):
  a notification-like and a newsletter-like raw mail and every hiding technique.
- Web: `prepareMailHtml` removes hidden remnants of stored bodies and replaces blocked images with sized placeholder boxes
  (`blockedImagePlaceholder`, `.dt-ph`: outline, alt text, no broken-image icon; trackers dropped); `MAIL_FONT`
  (Source Sans 3 17/1.6 + system sans) as the frame default, `appFontFaces` copies Source Sans 3 (family quoted);
  `mail-adapt.ts`: borders always keep their shape in the dark (outline-to-ground rule removed), placeholders never
  recoloured, `unstackNarrowText` (after layout: hide ≤ 2 px text boxes, free squeezed ones),
  `matchPlaceholderOutlines` (an outline on a card's border takes that border's colour: one line, design review round 2).
  Plain-text mail (`MessageCard` `TextBody`) in the UI sans.
- ADR-039 (ADR-038 was taken by TASK-011b, merged meanwhile); DESIGN.md (typography table, message body); `docs/technical/web.md`, `sync-engine.md`.

## Files changed (path — why)
- `packages/mail-html/src/{hidden,fixtures,fidelity.test}.ts` (new), `sanitize.ts`, `sanitize.test.ts` (generic family
  now appended), `index.ts`, `package.json` (subpath exports).
- `apps/web/app/_lib/{mail-frame,mail-adapt}.ts`, `mail-frame.test.ts`, `_components/{MailFrame,MessageCard}.tsx`,
  `package.json` (workspace dependency `@dt-mail/mail-html`), `pnpm-lock.yaml`.
- `apps/web/e2e/mail-fidelity.spec.ts` (new), `mail-body.spec.ts` (blocked hero keeps a box; our sans loaded; 19 px in
  the reflow test because Source Sans 3's identical paragraphs did not reflow between the two widths at 17 px),
  `screenshots.spec.ts` (TASK-016d shots).
- `packages/mail-html/src/snippet.ts`, `snippet.test.ts` (TASK-011b): its own `hides` replaced by `isHiddenStyle` (one
  rule, coordinator's request); new tests: a `font-size: 0` column wrapper's text is visible, a `width: 0` preheader
  still leads. `SNIPPET_VERSION` not bumped: only those rare cases differ, and only for bodies fetched from now on.
- `apps/worker/src/bodies/snippets.int.test.ts` (TASK-011b): the rebuilt snippet of a stored mail is now the preheader
  alone, as at fetch time — the old expectation pinned the limitation that stored HTML lost `max-height:0`.
- Docs: ADR-039, DESIGN.md, technical docs, spec, this file, `docs/tasks/TASK-016d/*.png`.

## Deviations from the task (and why)
- Hidden content is kept in the stored HTML as `display: none` only, not removed: TASK-011b (#84, merged while this
  task ran) builds and rebuilds snippets from the stored HTML and reads the preheader from `display: none`; removing it
  broke its test `uses the preheader of sanitised (stored) HTML`. The client removes it before rendering, so nothing
  of it renders or can be revealed by a later remap.
- Blocked images are drawn as `<span>` placeholders, not as the `<img>` itself: Chrome draws a broken-image icon in a
  sized `<img>` without `src` (seen in the first after-shots), Outlook does not.
- `font-size: 0` alone is not "hidden": layouts put it on cells that hold inline-block columns; its own text renders at
  0 px anyway. It counts together with `line-height: 0`, transparent text or a zero height.
- No "before" shot for the fontless case (added in design review round 1); the earlier serif look is in
  `docs/tasks/TASK-016b/*-plain-after.png`.

## New dependencies (package@version — why)
None (`@dt-mail/mail-html` is a workspace package, now also used by `apps/web`).

## How to verify (command — expected result)
- `pnpm --filter @dt-mail/mail-html exec vitest run` → 123 passed (with TASK-011b's snippet tests)
- `pnpm build && pnpm --filter @dt-mail/web exec playwright test e2e/mail-fidelity.spec.ts --trace off` → 20 passed
- `SCREENSHOTS=1 SHOT_TAG=after pnpm --filter @dt-mail/web exec playwright test screenshots -g fidelity --trace off`

## Test results (real outputs, counts)
```
After rebasing on origin/dev (b414416, TASK-011b):
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check → exit 0, Tests 558 passed (558)
apps/worker bodies (sanitiser security corpus)                       → Tests 32 passed (32)
pnpm test:e2e (full)                                                  → 236 passed, 90 skipped (opt-in screenshots, layout-specific)
mail-fidelity + mail-body + mail-dark + mail-security (after round 2) → 65 passed
pnpm test:int                                                         → Test Files 39 passed (39), Tests 362 passed (362)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Sanitiser hiding off (the `display:none` rewrite in the `*` transform disabled) → `Tests 46 failed | 75 passed (121)` →
   restored → `Tests 121 passed (121)` (123 with the two shared-rule snippet tests added afterwards).
2. Client removal of stored hidden remnants off, and `unstackNarrowText` not called → desktop `✘ … a body stored by the
   older sanitiser still hides its preheader remnants`, `✘ … no text stands one letter per line in a squeezed column`
   (4 failed, 6 passed) → restored → `20 passed`.

## Design review
- Round 1: FAIL — High: placeholder outline inside the card border (doubled frame), outline louder than card borders;
  Medium: alt text small/centred/at the edge, logo alt ink and underlined, mobile button over the footer (answered: the
  thread pane already has 112 px bottom padding; the shot is the first viewport); Low: image notice on the fontless mail
  (comes from the mock's remote-image count, outside the task). Font decision: agreed (sans for fontless and plain
  mail, 17/1.6). Fixed: outline on the box edge at ink 15 %, alt text in its own inline-block (12 px muted, left, 8 px
  inset, no link underline), placeholders skipped by the colour walk.
- Round 2: FAIL — High: outline stacked on the card border (two translucent strokes). Fixed with an opaque outline colour
  and `matchPlaceholderOutlines` (same colour as the border it lies on; e2e asserts equality).
- Round 3: **PASS** (hierarchy 8, composition 8, typography 8, colour 8, layout 8, components 8, responsive 8,
  accessibility 7, brand fit 8, fidelity-to-Outlook 8). Low notes left open: a dark mail-authored button within 1.14:1 of
  the surface (kept fill, as ADR-036 and Outlook); the free-standing placeholder outline is a few levels stronger than
  one mail's very faint card frames; the 1 px seam at the frame's top on mobile is pre-existing (TASK-016c).

## NOT RUN (item — reason)
- Real mail / the Owner's mailbox — never (manifest); synthetic fixtures only.
- A comparison against real Outlook screenshots — none in the repo; the reviewer judged against the described Outlook look.

## Docs updated
ADR-039, `docs/design/DESIGN.md`, `docs/technical/web.md`, `docs/technical/sync-engine.md`, spec + feedback,
screenshots `docs/tasks/TASK-016d/` (`before` = current dev, `after`).

## Open questions / risks
- Bodies stored before keep what the old sanitiser removed (long font stacks, border longhands, `<body>` styles) until
  they are fetched again; only their hidden remnants are fixed in the client. A re-sanitise of stored bodies would need
  the raw HTML (not stored) — a refetch task if the Owner wants old mail to improve.
- Newsletters scaled below ~0.6 on phones make alt and footer text small (pre-existing, ADR-034); reflowing single-column
  mail instead of scaling could be a separate task.
