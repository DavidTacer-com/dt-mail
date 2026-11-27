# TASK-016 feedback
Status: DONE. Attachment download/preview landed during review: TASK-031-3 (merged into this branch) added signed
`downloadUrl`/`previewUrl` to the attachment entries.

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Code and security review (Review round 1) — high — yes (fresh context, probed attacks against the built app).
- Design review (2 rounds) — high — yes (screenshots vs the approved tile).

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR. No deploy (ADR-019).

## What I implemented
- `?thread=<id>` opens a conversation (reading pane ≥ 1280 px, instead of the list below), silent mark-read on open.
- `ThreadView` (labelled toolbar, subject, message count), `MessageCard` (open/collapsed, header, body states, image
  notice, attachments: download link, image thumbnail + "Predogled" in a new tab, disabled when the server cannot
  sign), `MailFrame` + `mail-frame.ts` (ADR-028: link normalisation, sandbox, CSP).
- Live client for `GET /threads/:id` and `GET /messages/:id/body`; fixtures and e2e mock for both and for the proxy.

## Files changed (path — why)
- `apps/web/app/_components/{ThreadView,MessageCard,MailFrame,MailShell,ThreadList,Icon}.tsx` — the view.
- `apps/web/app/_lib/{mail-frame.ts,mail-frame.test.ts,thread-actions.ts}`, `_lib/api/{types,live,fake,fixtures}.ts`.
- `apps/web/e2e/{thread-view,mail-security}.spec.ts`, `e2e/mock-api.ts`; `packages/i18n/src/{sl,en}.json`.
- Docs: ADR-028 (supersedes the architecture §7.3 sandbox line), `docs/02-ARCHITECTURE.md` §7.3, `docs/technical/web.md`,
  this spec + feedback.

## Deviations from the task (and why)
- `allow-same-origin` in the sandbox (the architecture said none): needed to size the frame; safe without
  `allow-scripts`; agreed with the coordinator, recorded as ADR-028.
- HTML mail shows Georgia when it has no fonts of its own (our web font cannot load inside the frame).

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm build && pnpm test:e2e` — 69 passed, 37 skipped (layout-specific and opt-in screenshot specs).

## Test results (real outputs, counts)
```
pnpm lint      → exit 0
pnpm typecheck → exit 0
pnpm test      → Tests 349 passed (349)  (after merging TASK-031-3)
pnpm test:sh   → server-doc.test: all passed
pnpm build     → exit 0
pnpm api:check → openapi.json and src/schema.ts are current
pnpm test:int  → Test Files 27 passed (27), Tests 241 passed (241)
pnpm test:e2e  → 37 skipped, 69 passed; thread-view + mail-security ×3: 51 passed
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. CSP meta removed → `✘ hostile HTML cannot run…` / tracker and frame URLs answered instead of blocked (`- Array [
   "https://evil.example/frame", "https://tracker.example/bg.gif", …`) → restored → passed.
2. `allow-scripts` added to the sandbox → `✘ …` / `Expected: "allow-same-origin allow-popups allow-popups-to-escape-sandbox"
   Received: "allow-same-origin allow-scripts …"` → restored → passed.
3. `normalizeLinks` bypassed → `✘ …` / `Expected: "_blank" Received: ""` → restored → `1 passed`.

## Review round 1
Code and security review (fresh context, probed ~25 attack vectors against the build; scripts, handlers, forms, top
navigation, meta refresh, `<base>`, third-party CSS/fonts/srcset/SVG/object/media, srcdoc break-out and opener were all
already blocked): 4 Medium, 7 Low — all fixed:
1. Medium — `target="_self"` loaded a third-party page inside the frame → `normalizeLinks` forces `_blank`; e2e clicks it.
2. Medium — per-link `referrerpolicy` leaked the app URL → attribute removed; e2e asserts.
3. Medium — unread messages folded after mark-read → open set decided once at opening; e2e with 3 unread messages.
4. Medium — focus lost on open → subject focused when loaded; e2e.
5. Low — Back reopened a closed conversation → `router.replace`; e2e.
6. Low — pending bodies polled forever → backoff, 8 tries, then the failed state.
7. Low — frame could only grow / hostile height → measured from the body, capped at 20 000 px.
8. Low — "Prikaži slike" blanked the message → `keepPreviousData`.
9. Low — CSP allowed any path on our origin → only `/api/v1/img/` and `/api/v1/attachments/`; DNS prefetch off.
10. Low — a11y: subject is h2 (list title is h1), articles named by their sender heading, collapsed cards
    `aria-expanded`, no unmanaged `role=toolbar`.
11. Low — tests/docs: security spec extended (`_self`, `_top`, `referrerpolicy`); ADR-028 wording made exact.

Design review round 1: FAIL (dark frame without padding, ~100-character lines, unlabelled toolbar, mobile sender block
wrapping, envelope glyph on the image notice) → fixed: padded bordered sheet, 560 px frame (≈ 66 characters), labelled
toolbar on wide screens, one-line name with the date and a truncated address line, image glyph, paragraph text.
Round 2: FAIL (≈ 84 characters per line; focus ring painted around the subject because the global `:focus-visible`
rule beat the `outline-none` utility; 16 px gap above attachments) → sheet capped at 560 px, the focus rule moved into
`@layer base`, 32 px gap. Round 3: **PASS** (all 8/10); Low note applied (header aligned to the sheet column).

## NOT RUN (item — reason)
- Real-server run of the view — no documented local "web against local api" recipe yet (asked of stream B2).

## Docs updated
ADR-028, `docs/02-ARCHITECTURE.md` §7.3, `docs/technical/web.md` (thread view section, e2e), spec + feedback.

## Open questions / risks
- Dark-theme users see HTML mail on a light sheet; a dark rendering of mail would need colour rewriting (later, optional).
