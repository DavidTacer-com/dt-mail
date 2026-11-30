# TASK-018d feedback
Status: BUILT. "Posreduj" opens the full composer with the original and its attachments (copied on the server); the
sent message carries them. Verified by unit, integration (Dovecot), e2e (mock api) and stack E2E (Mailpit).

## Models used (part — tier — subagent yes/no)
- Investigation, spec, ADR, api, worker, web, tests, docs — high — no (stream B7 lead).
- Design review rounds 1 and 2 — high — yes (separate reviewer agents that saw only the screenshots and the brief).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## Root cause of the "odd window"
Forward opened through the reply path: `open({ init, inline: threadId })`, which shows the composer as a box under the
conversation. The original was put into the TipTap body as a blockquote (TipTap drops what it cannot model), and only
when the body query had resolved; attachments were never part of it. Forward is now a server-made draft opened like
"Novo sporočilo"; the original is not in the editor.

Also found and fixed: "Povečaj" (expand) never worked for any composer. The window had both `md:relative` and
`md:fixed`; the later CSS rule (`relative`) won, so it stayed in the dock, right-aligned and taller than the screen.

## What I implemented
- Api: `POST /messages/:id/forward` (`ForwardController`, `DraftsService.forward`, builder `drafts/forward.ts`), DTO
  fields `attachments[].state/errorCode/inline`, `forwardedHtml`, `forwardedText`; send refuses pending/failed/>25 MB;
  `PUT` may keep (not grow) an oversized set; forward records the draft change (ADR-053).
- Migration `0033_forward` (0031 and 0032 are reserved for C15 and A5 by the coordinator).
- Worker: `forward.fetch` (`jobs/forward.ts`), `failForwardCopies` on final failure, shared `draftContent` for
  `draft.append` and `outbox.send`; `@dt-mail/mime` inline parts (`cid`).
- Web: `forwardMessage`, Posreduj → draft window, forwarded part in a `MailFrame` under a caption and left rule,
  chips with pending/ready/failed, polling, send guards, i18n (sl, en); reply attribution "Dne {date} je {name}
  napisal:"; expand fix; the editor keeps room above the forwarded part and the send row sticks to the window bottom.
- ADR-054; docs: api.md, sync-engine.md, database.md, web.md; spec `TASK-018d-forward.md`.

## Deviations from the task (and why)
1. ADR-054 and migration 0033 instead of 052/0031: the coordinator reserved 0031/ADR-053 for C15 (landed) and
   0032/ADR-052 for A5. 0033 must land after A5's 0032 (migrations land in number order).
2. Text originals: the text part has the original below the header without `>` quoting (as Gmail and Outlook forward);
   in HTML it is escaped text with its line breaks.
3. Signature: identities still have `signatureHtml: null`, so a forward starts with an empty line; the composer's
   signature logic (TASK-038) never swaps on a stored draft.
4. "Cache-missing path": attachment content is never cached (`storage_key` always null), so every forward takes the
   IMAP path; there is no cache-hit branch to test.
5. Size: ~2 200 changed lines, over the ~1 200 asked: ~340 are the generated client, ~900 are tests. Not split,
   because migration, api, worker and web only make sense together.

## New dependencies
None.

## How to verify
- `pnpm lint && pnpm typecheck && pnpm test && pnpm api:check` — green.
- `pnpm test:int` (Docker stack up) — green.
- `pnpm --filter @dt-mail/web test:e2e -- e2e/forward.spec.ts` — 6 passed.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack` — includes "forward with attachments …".

## Test results (this session, after the rebase onto 9799562)
- Unit: `Tests 770 passed`.
- Integration: `Test Files 55 passed (55), Tests 472 passed (472)`; new: `apps/api/src/drafts/forward.int.test.ts` (7),
  `apps/worker/src/jobs/forward.int.test.ts` (4).
- E2E (mock api, desktop + mobile): `forward.spec.ts`, `compose.spec.ts`, `send.spec.ts`, `send-reliability.spec.ts`
  → `83 passed, 1 skipped` (the skip is an existing desktop-only test on mobile).
- Stack E2E before the rebase: `12 passed (2.4m)`, including the new forward test (16.8 s): bytes of the PDF equal in
  Mailpit, the removed CSV absent, header block in the text part, no In-Reply-To. On the rebased tree: `12 passed (2.3m)`.

## Deliberate breaks
- D1 ownership: dropped `mb.user_id = p.userId` from the forward query → `another user's message … is 404` failed with
  `expected [ 201, undefined ] to deeply equal [ 404, 'not_found' ]`; restored → 7 passed.
- D2 MIME: `draftContent` returned without the forwarded part → two worker tests failed (`expected '<p>Glej spodaj.</p>'
  to contain '---------- Posredovano sporočilo ----…'`); restored → 4 passed.
- D3 send guard: the pending check disabled → `expected [ 201, undefined ] to deeply equal [ 409, [ { … } ] ]`;
  restored → passed.

## Design review (skill design-review, independent reviewer per round)
- Round 1 FAIL: expanded window clipped and right-aligned (Critical); forwarded part not visibly read-only (High);
  three stacked rules around the chips; mobile editor too tall. Fixed: expand bug, caption + left rule, one divider,
  chips above the forwarded part, smaller empty editor (docked and mobile), sticky send row.
- Round 2 PASS (scores 7–8). Open Medium notes, left for later: the forwarded text is full ink colour (it is the mail's
  own HTML in the sandboxed frame; tinting it would change how the original looks); a sliver of content shows below
  the send row in the phone screenshots (also how the phone composer behaves elsewhere; not checked further).
- Screenshots: `docs/tasks/TASK-018d/` (desktop docked "preparing", desktop expanded "ready" with a failed copy,
  mobile, light and dark). The date in the header of these shots comes from the e2e fake; the api writes e.g.
  "sobota, 28. november 2026 ob 10:14".

## NOT RUN
- A forward against the real `mail.datavallis.com` (never against a real mailbox; manual check on prod after release).

## Docs updated
ADR-054, `docs/technical/api.md` §Forward, `sync-engine.md` §Mail jobs, `database.md` §0033, `web.md` §Composer,
spec and this file.

## Open questions / risks
- Forwarded copies count toward the 250 MB upload quota until orphan uploads are cleaned up (TASK-024). A user who
  forwards large attachments often can hit `attachments: quota`.
- Copies stay "pripravljam …" while the original's mailbox is paused (password changed) until the next sign-in, and
  stay pending forever if that mailbox is removed meanwhile (its jobs are purged). Rare; a later cleanup can fail them.
- No spinner icon in the design system; pending is text only.
