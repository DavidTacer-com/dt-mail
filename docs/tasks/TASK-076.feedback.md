# TASK-076 feedback — Polish of the reply-reminder bar
Status: IN REVIEW — PR into `dev`, not merged.

## Product decisions (Owner unavailable; authorized)
1. **Chevron:** one down chevron, rotated -90° when closed (same pattern as »Moje mape«), `aria-expanded` unchanged.
2. **Separation:** existing tokens only — bar `bg-chip`, reminder rows `bg-chip/40` plus a 3px brand inset accent on the left,
   a 12px `bg-paper` divider with top border after the last reminder. Both themes follow the tokens.
3. **Focus:** `outline-none focus-visible:outline-2 focus-visible:outline-ink` on the toggle (inset, so it is not clipped).
4. **Screenshots:** the repo has no e2e artifact upload for screenshots; none committed, described in the PR instead.
