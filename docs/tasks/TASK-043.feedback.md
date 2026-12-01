# TASK-043 feedback

## What was done
- `AssistantPanel.tsx`: on a phone, publishes the input form's height + 12 px as `--dt-toast-bottom` (ResizeObserver, removed on close).
- `RichEditor.tsx`: with the AI panel open the editor area is `min-h-44 shrink-0` (`md:min-h-36`) instead of `min-h-24`.
- `AiAssist.tsx`: panel cap `max-h-[40dvh]` (was 45dvh), `md:max-h-52` (was `md:max-h-80`), scrolls inside.
- Spec `e2e/small-fixes-2.spec.ts` (8 tests: 2 per project × theme). Synthetic fixtures only.

## Screenshots
`docs/tasks/TASK-043/{before,after}-{toast-assistant,composer-ai}[-phone]-{light,dark}.png`

## Deliberate breaks (real output)
Source fixes stashed, web rebuilt, spec run:
- `4 failed | 4 passed`: phone toast test `Expected: <= 724.21875  Received: 743` (toast over the form, light and dark);
  desktop editor test `Expected: >= 130  Received: 96`. Fixes restored → `8 passed`.

## Test results
- `playwright test small-fixes-2 ai-assist assistant compose small-fixes` (desktop + mobile) → `85 passed (1 skipped)`.
- `pnpm lint` clean, `pnpm typecheck` clean.

## NOT RUN
- Full e2e suite and unit tests locally (CI runs all).
