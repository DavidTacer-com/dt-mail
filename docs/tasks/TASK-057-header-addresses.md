# TASK-057 — Addresses in the message header and the composer's chips
Depends on: TASK-051 (collapse), TASK-054 (draft badge), TASK-039 (recipient suggestions)
Read first: docs/00-MANIFEST.md, `MessageCard.tsx`, `RecipientField.tsx`, `Tooltip.tsx`

## Goal
Owner (2026-12-10, screenshot of his own sent message, header "jaz · za Urška …"): "ne morem videti e-pošte prejemnika, ga
kopirati pa nič … ko kliknem na ime Urška, se thread zapre." Same for the composer chips (coordinator): a chip shows only the
display name, the address is neither visible nor copyable.

## Scope (web only; no API, no migration, no ADR)
1. `PersonPopover`: each person (sender, To, Cc, composer chip) is its own button. The address shows as a tooltip on hover and
   keyboard focus; a click or tap opens a small popover: name, address (selectable), "Kopiraj naslov" (toast), and the caller's
   actions: header "Novo sporočilo"; chip "Uredi", "Odstrani". No "Dodaj v stike": contacts are derived, no write API.
2. "Podrobnosti" chevron on the header: Od, Za, Kp, Skp (own copies), Datum (full), Zadeva, Nabiralnik, as plain text.
3. Only the header's empty space or the fold button collapses a message. Names, addresses, details, links, buttons and a text
   selection never do. A conversation of one message cannot be collapsed (no fold button, no click fold).
4. Composer: Backspace/← on the empty field selects the last chip; Ctrl/Cmd+C copies `Name <address>` (address alone without
   a name); Backspace/Delete removes the selected chip. Before, Backspace removed it at once.
5. Keyboard and screen reader: buttons with names that include the address, `aria-expanded`/`aria-controls`, Escape returns
   focus, Tab stays in the popover, the chip selection is announced. i18n sl/en. Phone: tap opens a bottom sheet.

## Decisions already made
- The old header fold-on-click is kept but narrowed (see 3); a visible fold button (`data-toggle`) replaces the sender button.
- Chip `title` is dropped (the tooltip replaces it) except for invalid chips (it explains why).

## Tests
- E2E `header-addresses.spec.ts` (desktop + mobile): popover + copy (clipboard read back) + toast and nothing folds; name,
  address line and details never fold, the avatar still does; details show Od/Za/Kp/Datum/Zadeva/Nabiralnik; single-message
  thread has no fold button and the header click changes nothing; keyboard open/Tab/Escape/focus; tooltip on hover; "Novo
  sporočilo"; composer chip copy, Uredi, Odstrani; chip selection with Ctrl+C and Backspace.
- Re-run: `recipient-suggest` (title assertion changed), `threads-in-list`, `compose`, `message-actions`, `draft-badges`.

## Must not touch
`apps/api`, migrations, `packages/api-client`.

## Acceptance criteria
- The Owner's case: click "Urška" in the header, the message stays open and the address is shown and copyable.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` and the touched e2e specs pass; screenshots in `docs/tasks/TASK-057/`.
