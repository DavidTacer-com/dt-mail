# TASK-043 — Small fixes batch 2 (assistant toast, composer with AI panel)
Depends on: TASK-028 (composer assist), TASK-029 (assistant panel), TASK-038 (toast offset)
Read first: docs/tasks/TASK-029.feedback.md, docs/tasks/TASK-028.feedback.md, `apps/web/app/_components/{Toaster,AssistantPanel,RichEditor,AiAssist}.tsx`

## Goal
Two follow-ups logged by earlier streams. Web UI only; no migration, no ADR.

## Scope
1. **Toast over the assistant sheet (phone).** The sheet is full screen (z-40) and the app's single toast sat at its default
   position over the sheet's input and buttons. `AssistantPanel` (phone only, while shown) publishes its input form's height
   + 12 px as `--dt-toast-bottom` on `<html>` (ResizeObserver) and removes it on close/unmount; the Toaster already reads it
   (TASK-038). Desktop is unchanged (the toast is bottom left, the panel a right column).
2. **Composer with the AI panel open.** The editor was squeezed to `min-h-24` between the fields and a panel up to 320 px.
   While the panel is open the editor keeps `min-h-44` (phone) / `md:min-h-36` (docked desktop) and does not shrink; the
   panel's cap is `max-h-[40dvh]` / `md:max-h-52`, scrolling inside.

## Acceptance
- Phone: after confirming an assistant action, the toast (with Razveljavi) is fully visible, directly above the form, never over
  the textarea or the send button; the variable is removed when the sheet closes. Desktop: toast and panel do not overlap.
- Composer, reply with the draft preview open (tallest state), desktop and phone, light and dark: at least 130 px of the editor
  is visible and the "Pošlji" row stays in the viewport.
- E2E `apps/web/e2e/small-fixes-2.spec.ts` (desktop + mobile, light + dark); existing ai-assist, assistant, compose specs stay green.
