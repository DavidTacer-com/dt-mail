# TASK-027b — Settings dialog layout (fix)
Depends on: TASK-022-1, TASK-022-5, TASK-027
Read first: `apps/web/app/_components/SettingsDialog.tsx`

## Problem
Owner, prod, desktop, dark (2026-12-01): after switching on "Vklopi AI pomočnika" the dialog was a tall box; the content was
cut by a horizontal edge under the top of "Shrani ključ" (Obvestila, rest of AI, Aplikacija hidden); after scrolling the content
showed but a large blank area filled the rest of the dialog.

## Cause (honest status)
The dialog's height came from a flex chain: `<dialog>` (`open:flex`, `max-h`, `overflow-hidden`) around a body with
`flex-1 min-h-0 overflow-y-auto` (flex-basis 0% inside an auto-height container). Its size depended on the engine re-resolving
that chain when the content grew (the AI section adds a key field on toggle). No animation, fixed height or `max-height` on a
wrapper exists in the sections. **Not reproduced**: in the Chromium available to the agent (Playwright, 1280×800, 1440×900,
560 high, light/dark, all AI states) the old layout measured correctly; no Safari/Firefox was available. The fix removes the
dependency instead of patching one engine: no flex or percentage chain is left to resolve.

## Fix
`SettingsDialog`: the `<dialog>` itself is the scroller (plain block layout, `overflow-y-auto`, `max-h-[min(760px,100dvh-3rem)]`,
full screen below 768 px), the header is `position: sticky` (phone: carries the safe-area top inset), the body has no height
rule. Its height is its content up to the max; header and close stay visible; bottom padding 20 px, no blank area.
Section anchors use `scroll-mt-20` to clear the sticky header. No ADR, no migration.

## Tests
`e2e/settings-layout.spec.ts` (desktop 1280×800 and 1440×900, phone project; light + dark): toggling AI on → "Shrani ključ" and
"Aplikacija" visible, inside the dialog's visible rect and below the header; dialog inside the viewport; at the end of the scroll
the last section is followed by ≤ 48 px of dialog (desktop; a phone sheet is full-screen); no sideways scroll. Also own key
saved (Zamenjaj / Prekliči / Odstrani), managed with usage bar, both radios, Obvestila. `SETTINGS_SHOTS=<dir>` writes
screenshots: `docs/tasks/TASK-027b/before|after/`.
Deliberate break: a fixed `h-[420px] overflow-hidden` on the body → the 4 desktop toggle tests fail; restored → pass.
Limit: the old layout also passes in Chromium (not reproduced), so these tests guard the contract, not that exact engine bug.

## Design review
Self-review of the after screenshots (not a separate reviewer): content never cut, dialog hugs content (≈ 750 px at 1280×800 with
managed, 524 px with AI off), header stays, phone is a full-screen sheet with its blank area only below short content.
