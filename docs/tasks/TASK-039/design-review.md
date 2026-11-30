# Design review — TASK-039 recipient dropdown

Quick review by the implementing agent (no separate reviewer agent was run; stated honestly). Screens: `{desktop,mobile}-{light,dark}-{list,accent}.png`
(fixture contacts, example.test only). Judged against the existing composer, MailboxMenu panel and tokens.

## Round 1 — findings
1. [High] Mobile: the list sat under the input column only, so addresses were cut ("ana.novak@primer.ex…") and the 8th row was
   clipped at `max-h-72`. → The list now spans the field row (`inset-x-2`), `max-h-[min(24rem,50vh)]`; full addresses show at 412 px.
2. [Medium] Desktop: first version overlapped nothing important; the list covers Zadeva and the top of the body while open
   (expected for a dropdown, it closes on Escape, pick or blur). Accepted.

## Round 2 — PASS (self)
- Hierarchy: name semibold ink, address muted, one line; people without a name show the address in ink.
- Active row uses `bg-selected` (as the sidebar), hover `bg-hover`; contrast fine in light and dark.
- Rows are 44 px on touch (`min-h-11`), 40 px from md; same panel look as the mailbox menu (border, radius, shadow).
- Accessibility: combobox + listbox + options, `aria-activedescendant`, polite count, Escape closes only the list.
Not judged: very long names on mobile (name truncates at 45 % width), real address books.
