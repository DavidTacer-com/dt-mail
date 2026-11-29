# Design review — TASK-020-2 search UI

Skill: design-review (adapted to an app screen: the screenshots come from `e2e/screenshots.spec.ts` with
`SCREENSHOTS=1`, fixture mail only; there is no competitor copy, so no copy check). Reviewers were separate agents that
saw only the screenshots, `docs/design/DESIGN.md`, `BRIEF.md`, the quality bar and the TASK-034 screens of the existing
app: **independent**.

## Round 1 — FAIL
Scores: hierarchy 6, composition 6, typography 4, colour 5, layout 7, components 5, responsive 7, accessibility 6,
brand fit 5. Required changes and what was done:
1. [High] Operators set in a monospace face, wrapping mid-token → a list in Source Sans: operator semibold ink, muted
   explanation, no wrap inside an operator.
2. [High] Browser-blue native clear × in the field → hidden (`::-webkit-search-cancel-button`).
3. [High] Two × controls → one: the header × leaves the search (44 px target, tooltip, "Zapri iskanje").
4. [High] Header does not say what was searched → "Za »…«" under the title, before the scope. No count: the api has
   no total, and a count of loaded rows would mislead (accepted in round 2).
5. [Medium] No-results centred and small, a different component → one shared left-aligned state; one action
   "Išči tudi v Smetnjaku" (adds `in:trash`).
6. [Medium] Sidebar marks Prejeto active during search → no folder is current while searching.
7. [Medium] Mobile state text inset 8 px off the header edge → `px-4 md:px-5` as the header.
8. [Medium] Rows do not show why they matched → searched words marked in subject and snippet, semibold ink, no fill.

## Round 2 — PASS
Scores: hierarchy 8, composition 8, typography 8, colour 9, layout 8, components 7, responsive 8, accessibility 7,
brand fit 9. Previous changes: 2–8 done, 1 partly (`before:` was in muted text). Medium follow-ups, all done after the
verdict: the blank-query state is titled "Iskanje" (results keep "Rezultati iskanja"); one operator per row
(`is:unread`, `is:starred`, `after:`, `before:` each on its own row); the no-results line is "Ni zadetkov." (the header
already shows the query). The reviewer's note that a semibold match is invisible on unread (bold) rows: matches on
unread rows are also underlined.

## Remaining / out of scope
- The desktop sidebar footer is clipped at 900 px height; it comes from the mailbox groups (TASK-033-3), not from search.
- Fixture rows are repetitive, so rhythm with varied real mail was not judged.

Screens: `{desktop,mobile}-{light,dark}-{results,no-results,empty}.png` in this folder (final state).
