# Design brief — DT Mail web app

> Strategy before pixels. Sources: Owner's messages in the stream C session (2026-11-27),
> `docs/01-PRODUCT-SPEC.md`, ADR-009. Assumptions are marked.

## 1. Decisions confirmed with the Owner
| Decision | Answer | Date |
|---|---|---|
| Brand | New visual identity for the app. The existing **DT logo** (block mark, white/black blocks with one green block) stays unchanged; add "mail" or a derivation to it. Owner: "svoje stile določi, ker mora biti lepo berljivo, očem prijazno … DT logotip, ki hočem da se obdrži, pa naredi spodaj mail al neko izpeljanko" | 2026-11-27 |
| Feel | "Miren, papirnat" (calm, paper-like), readable and easy on the eyes | 2026-11-27 |
| Scope | Web app shell, thread list, thread view, compose (TASK-014/015/016/018); languages sl + en | task index |
| Primary action | Read and act on mail fast; compose | product spec |
| Chosen direction | **A · Papir** — Owner: "ja, top mi je dizajn kar sem zgoraj na slikah videl" (also covers the ink DT mark on light surfaces and the self-hosted fonts shown) | 2026-11-27 |

First attempt was to follow davidtacer.com's identity; the site could not be reached from the cloud
session (network policy), and the Owner then chose a new identity around the DT mark.

## 2. Product
- A Gmail-class webmail client for ordinary IMAP/SMTP mailboxes; first user the Owner, then the
  Owner's clients as a hosted, later white-labelled webmail (`docs/01-PRODUCT-SPEC.md` §1).
- Gmail's interaction patterns, own look; colours, type, icons and name come from the tenant theme
  (ADR-009, spec §6). The design system must therefore be token-based and re-colourable.
- Must not change: Gmail mental model (threads, labels, docked compose, shortcuts).

## 3. Audience
| Segment | Needs | Objections | Context |
|---|---|---|---|
| Owner / power user | Several mailboxes in one inbox, speed, keyboard, phone | Clutter, slow list | Hours per day, desktop + phone |
| Client employee | "Works like Gmail", no setup | Unfamiliar, technical-looking UI | Office desktop, often small laptop screens |

Primary user in one sentence: someone who reads mail for hours a day and wants it to feel calm,
legible and quick.

## 4. Market and patterns
Webmail clients the audience knows (from the planning session's market check, ADR-001): Gmail,
Outlook on the web, Roundcube (typical on hosting mail servers), Fastmail, Proton, HEY.
Shared clichés: cool blue/white palettes, dense grey lists, system sans everywhere, blue primary
button, colour-coded label soup. Roundcube in particular reads as dated and technical.

Gap we can own: **a mail client that reads like paper** — warm neutral surfaces, a type system
chosen for long reading, one accent with one job (the green block of the DT mark), and a brand
mark that is instantly recognisable in the corner.

References (Inspo, inspiration only — composition and mood, never layout or copy):
- capacities-io — calm app surface with a serif reading column inside a light sans UI.
- forestadmin-com — muted green handled quietly with a serif; shows lime can stay calm.
- dia-com — cream canvas, soft serif; warmth without decoration.
Inspo is mostly marketing pages; no webmail product screens were available, so app patterns
come from the product spec (Gmail model) rather than from references.

## 5. Positioning
- One line: the calm, legible webmail for people whose mail lives on their own server.
- Proof points: instant UI (local-first), works with existing mailboxes, privacy by default (remote
  images blocked).
- Tone: calm, precise, friendly; not playful or "techy".

## 6. Screen plan (style tiles)
| # | Area | Job |
|---|---|---|
| 1 | Sidebar | Brand, compose, folders with counts, mailboxes, labels, sync state |
| 2 | Thread list | Scan unread vs read at a glance; sender, subject, snippet, time, labels, attachment |
| 3 | Reading pane | Comfortable long reading; image-blocking notice; reply/forward |
| 4 | Mobile | List first, search on top, compose button in thumb reach |
| 5 | System strip | Logo lockups, palette with roles, type specimen with č/š/ž |

All mail content in the tiles is synthetic (invented names on `zgled-*.si`/`primer.si`-style
example domains).

## 7. Assets
| Asset | Status | Notes |
|---|---|---|
| DT logo | have (vector, `docs/design/logo/`, 2026-11-27) | Owner's SVGs on dark and on light; green `#92F90A`. The first raster-based reconstruction is replaced. |
| "mail" derivation | built | Block-built lowercase "mail" in the same block language; the dot of the i is the green block. |
| Fonts | have (open licence, OFL) | Literata, Source Sans 3, Onest, Figtree, Source Serif 4 via Fontsource npm packages (self-hosted). |

### Content needed from the Owner
| Item | Exact request | Status |
|---|---|---|
| Logo vector | SVG/AI/PDF of the DT mark, so the app uses the exact original | received 2026-11-27 |

## 8. Design directions considered
| Direction | Idea | Why it fits | Risk |
|---|---|---|---|
| A · Papir | Warm paper surfaces, Literata serif for reading, Source Sans 3 for UI, airy two-line rows | Most direct answer to "miren, papirnat" and "očem prijazno" | Serif headings may feel editorial to some clients |
| B · Grafit | Graphite sidebar as the ground for the logo, dense one-line rows with labels inline, Onest throughout | Strongest brand link to the black DT mark; power-user density | Less "paper", the black rail is heavier on the eyes |
| C · Pismo | The open message is one sheet of paper on a neutral desk; list and message swap (no split panes), icon rail, Source Serif 4 18 px for reading, Figtree UI | Most "paper" of the three; maximum room for reading | Less overview on wide screens; one more click between list and message |

Recommendation: **A · Papir** — it best matches the Owner's brief (calm, paper, readable) while
the block mark and green unread block keep it distinctly DT.

## 9. Open questions
- Exact original logo vector (see assets).
- Whether "mail" stays block-built or the Owner prefers a typeset word next to the mark.

## 10. Review of the tiles (design-review, independent reviewer)
- Round 1: A, B, C all FAIL. Fixed: green limited to unread + logo, crisp small-size lockup, no slashed
  zeros (A's UI face changed from Atkinson Hyperlegible Next to Source Sans 3), mobile FAB padding,
  no selection on mobile, B row anatomy, C rebuilt from "Mehko" (rounded, green ground) to "Pismo".
- Round 2: **A PASS**; B FAIL (generic dense inbox, snippets still cut, not distinct from A in dark
  and on mobile); C FAIL (strong idea, but only one desktop screen designed; no list state, mobile
  not distinct). A's three Medium notes fixed after round 2 (measure ≤ ~65 characters, list snippet
  15 px, account markers without caps micro-text).
- Shown to the Owner: A only, as the recommended direction; B and C dropped per the review rule
  ("a tile that fails is fixed or dropped"). C's sheet-on-desk idea is offered as an optional
  full-width reading mode inside A.
