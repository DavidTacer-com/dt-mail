# Design direction — DT Mail web app

Status: **Accepted** (Owner, 2026-11-27: "ja, top mi je dizajn kar sem zgoraj na slikah videl"). Strategy and the
directions considered: `BRIEF.md`. Implemented by TASK-014 (tokens in `packages/tokens`, shell in `apps/web`).

## Project and audience
- Product: Gmail-class webmail for ordinary IMAP/SMTP mailboxes; later white-labelled for the Owner's clients.
- Users: the Owner (power user, hours a day, desktop + phone) and client employees ("works like Gmail").
- Primary goal: read and act on mail calmly and fast. Languages: sl (default), en.

## Brand decision
- New identity around the Owner's existing **DT logo**, which stays unchanged (Owner, 2026-11-27).
- Kept exactly: DT block mark geometry and its green `#92F90A` from the Owner's vector (`docs/design/logo/`, received
  2026-11-27; it replaced the first reconstruction from a raster, which had measured `#8EF503` and a taller third row).
  On light surfaces the mark is drawn in ink blocks, as in the Owner's own `on-light` version.
- Added: "mail" built from the same blocks, the i's dot is the green block.

## Design direction
- Name: **A · Papir**.
- The one idea: mail that reads like paper — warm paper surfaces, a book serif for reading, and the DT green block
  used only where the logo uses it: as the unread marker.
- Not chosen: B · Grafit (dense, graphite rail; read as a generic power-user inbox), C · Pismo (one sheet of paper on
  a desk; only one screen was designed — kept as an idea for a full-width reading mode later).

## References (mood only)
| Reference | Screenshot | Take | Do not copy |
|---|---|---|---|
| capacities-io (Inspo) | Inspo capture | Serif reading column inside a quiet sans UI | Gradients, marketing layout |
| forestadmin-com (Inspo) | Inspo capture | Green kept calm next to a serif | Lime surfaces, pill buttons |
| dia-com (Inspo) | Inspo capture | Cream canvas, warmth without decoration | Photography, pastel accents |

## Visual identity (`packages/tokens`)
| Token | Light | Dark | Role |
|---|---|---|---|
| paper | `#F3EFE6` | `#161512` | App ground, sidebar |
| surface | `#FBF9F4` | `#1D1C18` | List and reading surfaces |
| hover | `#F0EBDF` | `#24231E` | Hover, search field |
| line | `#E2DCCE` | `#33302A` | Dividers, borders |
| field | `#857E71` | `#77715F` | Input borders (≥ 3:1 against paper and surface, WCAG 1.4.11) |
| ink | `#1E1C17` | `#ECE7DC` | Text, primary button, links (underlined), focus ring |
| muted | `#5F5A4F` | `#ABA496` | Secondary text |
| selected | `#ECE6D8` | `#2A2823` | Selected row (plus a 3 px ink bar), active nav item |
| chip / chipInk | `#ECE6D8` / `#4A463D` | `#2A2823` / `#CFC9BC` | Label chips |
| notice | `#F1ECDF` | `#24231E` | Banners (image blocking) |
| inverse | `#FBF9F4` | `#161512` | Text on ink |
| brand | `#92F90A` | `#92F90A` | **Only** the unread block and the logo |
| star | `#9A6700` | `#E3B341` | The filled star of a starred thread (list row and hover action, TASK-034c); ≥ 3:1 on every list surface |
| danger | `#A3261B` | `#F08A7E` | Errors; fill of the one destructive confirm button and hover/focus colour of the delete-forever icon (TASK-023-1); nowhere else |

Contrast (tested in `packages/tokens/src/index.test.ts`, all ≥ 4.5:1): ink on paper 14.8 / 14.8 (dark), muted on
surface 6.5 / 6.9, muted on selected 5.8 / 5.8, chip ink on chip 7.6 / 8.9. The lime block is 1.3:1 on paper: in the
light theme it gets a 1 px ink outline, and unread rows are also bold, so colour is never the only signal.

## Typography
Why: Literata was drawn for long reading on screens; Source Sans 3 is a calm humanist sans with plain zeros
(Atkinson Hyperlegible's slashed zero read as technical in review). Both OFL, self-hosted from Fontsource packages
(no request to Google), full Latin Extended (č, š, ž).

| Role | Font | Weight | Size / line height |
|---|---|---|---|
| View title (list) | Literata | 600 | 26 px |
| Thread subject (reading) | Literata | 600 | 28 px / 1.25 |
| Message body (plain text, mail without a font) | Source Sans 3 (then the system sans stack) | 400 | 17 px / 1.6, max 29 em (≤ 72 characters counted on the TASK-016f shots, TASK-016f), left-aligned in the full-width pane; HTML mail keeps its own font stack (ADR-039) |
| UI | Source Sans 3 | 400/600/700 | 15.5 px / 1.45 |
| Small (snippets, meta) | Source Sans 3 | 400 | 14–15 px |

No uppercase micro labels, no monospace outside code.

## Layout
- ≥ 1280 px: sidebar 248 px · list 360–440 px · reading pane.
- 768–1279 px: sidebar · list; the open thread takes the list's place (TASK-016).
- < 768 px: top bar (menu, search, DT mark), list full width, sidebar as a drawer, compose button bottom right; the
  list keeps ≥ 104 px bottom padding so the button never covers the last row.
- Rows: two-line rows (sender + time, subject, snippet, chips), ≈ 76 px; 1 px dividers.

## Components
- Compose: ink button with pencil icon; mobile: floating "Novo".
- Sidebar nav: icon + label + count (unread bold; drafts total in muted). Active: selected background, bold. "Neprebrano" (Unread, TASK-034) sits right under Prejeto and shows the Inbox's unread count.
- Mailboxes (TASK-033): small square marker in the mailbox's own colour (`tokens.marker`, 8 earthy hues per theme,
  ≥ 3:1 on every list surface, never lime or danger red) + address; "Vsi nabiralniki" uses a 2×2 block of the first
  four colours. In All inboxes the row's snippet line starts with the square + a short label; colour is never the only
  signal (label text, accessible "Nabiralnik <address>").
- Mailbox domain groups (TASK-033-3): header = chevron (muted, in the 20 px icon column; down open, right closed, no
  animation) + domain at UI size, semibold + unread sum. Rows inside are indented 27 px so their squares start on the
  header's text edge, and show only the local part (full address in the tooltip). A domain with one mailbox is a plain
  row with the full address, no header. A collapsed header holding the current mailbox takes the current look
  (selected fill + 3 px ink bar). Two controls since TASK-035-2: the chevron is its own 44 px button (own hover fill) that only opens and
  closes; the domain and sum are a link to the group view, which takes the same current look (bold domain) while shown.
  The group view's list header: the group's squares, the domain in ink semibold, "· N nabiralnikov" muted, "Vsi
  nabiralniki" underlined at the right.
- Preferences: segmented controls for theme (system/light/dark) and language (SL/EN) at the sidebar foot.
- Message body (TASK-016b, ADR-034): no card around it. The thread (subject, sender header, image notice, body,
  attachments, reply buttons) uses the reading pane's full width inside its gutters, with no wide-screen cap, like Outlook
  (TASK-016f, ADR-047): a fixed-width newsletter sits centred or left as its own CSS says; only running text is capped.
  Mail without its own colours reads like our text (app theme, Source Sans 3, 29 em; ADR-039); mail with its own colours
  keeps them on light paper in the light theme (its own white page ground stays as sent, as in Outlook), a layout wider
  than the pane scaled to fit. In the dark theme (TASK-016c, ADR-036) its colours are adapted like Outlook's dark mode:
  white and light grey grounds become our surface, dark text our ink, buttons keep their fill, links their hue (text ≥ 6:1 where possible, never below 4.5:1), images untouched (a dark transparent logo sits on a soft ink tile);
  a sun/moon icon button at the end of the message header shows the original colours (on paper). Boxes whose text
  touches their edge get 12/16 px inner padding. Card borders and radii stay (light grey → `line` in the dark); a
  blocked remote image keeps its size as an empty box with a 1 px outline and its alt text in 12 px muted sans, like
  Outlook (TASK-016d); both colours are computed against the ground behind the box (text aimed at 5.2:1, at least 4.5:1 — the floor on saturated mid-tones such as red or teal, where no text colour reaches more;
  outline 1.5:1; TASK-016f, ADR-047), and the text keeps 12 px when the layout is scaled. Wide tables scroll by themselves with an edge shadow.
- Image-blocking notice (TASK-016): notice background, the ink underlined action right after its sentence (TASK-016f).
- Focus: 2 px ink outline, offset 2 px, everywhere. Exception: a thread-list row focused by the keyboard (TASK-021b)
  draws the ring inset (offset −2 px) around the whole row, which runs edge to edge in a scrolling list.

## Motion
None beyond hover colour changes and the tooltip's 80 ms fade-in; `prefers-reduced-motion` removes both.

## Tooltips (TASK-034)
Ink box (`ink` ground, `inverse` text), 13 px semibold sans, 4 px radius, 8 × 4 px padding, a small shadow, at most
320 px wide; 6 px below the control (above when there is no room), never closer than 8 px to the viewport edge. A
shortcut follows the label in regular weight at 80 % opacity. Shown at once on hover and keyboard focus, never on touch.

## Accessibility
Landmarks (nav "Mape", main, skip link), `aria-current` on the active view, drawer as a modal dialog (focus in, Esc
closes, focus returns), radio groups for preferences, `lang` follows the locale.

## Do / Don't
- Do: one accent with one job; underline links; keep reading lines ≤ 70 characters; keep numbers in plain zeros.
- Don't: lime surfaces or lime buttons; colour-only states; card grids; pill-shaped everything; Inter/DM Sans defaults.

## Logo
`apps/web/app/_components/BrandMark.tsx`. UI sizes use the original grid snapped to pixels (blocks 6×5 px, 1 px seams, 23 px
tall) at whole-number scales with `shape-rendering: crispEdges`. The Owner's vectors are in `docs/design/logo/`.
Favicon and app icons (`apps/web/scripts/icons.mjs`, generated files committed): each size on its own pixel grid —
16 px blocks 2×2 with 1 px seams (the D–T seam dropped: their blocks never share a row), 32 px 4×4, 48 px and the
tiles the UI grid (6×5, ×3 for 180/192, ×8 for 512). `icon.svg` (16 px grid) is ink on light tabs and light ink on
dark tabs (`prefers-color-scheme`); the `.ico` 32/48, `apple-icon.png` and the manifest icons sit on an opaque paper
tile; green only on the DT block. Tab check: `docs/tasks/favicon/`.

## Evidence and assumptions
- Observed: two independent design-review rounds on the style tiles (BRIEF.md §10); Playwright screenshots in
  `docs/tasks/TASK-014/`.
- Unknown: tenant brand palettes (only `brand` is applied in dark mode, BRIEF/ADR-026).
