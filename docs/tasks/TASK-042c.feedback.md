# TASK-042c feedback — a connected AI app may send, only when the user turns it on

Status: DONE (Built; not on prod)

## Models used (part — tier — subagent yes/no)
- Whole task (design, ADR, code, tests, docs) — high — no subagent (security-critical, one coherent change).

## Pipeline (CI duration, deploy duration, runs triggered)
- One PR into `dev`; `ci-ok` result in the PR. No deploy (ADR-019).

## What I implemented
- Scope `mail.send`, opt-in (`OAUTH_OPT_IN_SCOPES`): asked for in the 401 challenge and the defaults, offered unticked
  with a warning on the consent page, granted only when the decision names it.
- Account switch `users.mcp_send_enabled` (default off) and `PUT /api/v1/connected-apps/send`; `sendEnabled` in the
  connected-apps list; per-app scope removal `DELETE /api/v1/connected-apps/{id}/scopes/{scope}` (grant and live tokens).
- Tool `send_draft {draftId}`: the grant's own draft only, through `OutboxService.send` with `AppSendRules` (share locks
  on user and grant, scope + switch + active user, ≤ 10 recipients, never the user's own mailbox addresses, 10 requests/h
  and 50/day per grant incl. cancelled), undo window `DT_MCP_SEND_UNDO_SECONDS` (default 60). Answers "scheduled",
  `sent: false`, `sendsAt`, `newRecipients`.
- Visible to the user: `GET /api/v1/connected-apps/sends`; web `AppSendsNotice` ("Claude bo poslal: … — Razveljavi",
  seconds left, new recipients; Razveljavi = existing `DELETE /api/v1/outbox/{id}`); live sync invalidates it on `draft`
  changes; Web Push `app_send` ("Claude bo poslal sporočilo" / subject / "Razveljavite v DT Mail.", subject hidden with
  "Skrij vsebino").
- Cancel on revocation: `cancelAppSends` in `revokeGrant` (all reasons, incl. "connect again" replacing a grant), in
  scope removal, and when the switch goes off. Worker: last check before `scheduled → sending`, else `cancelled`
  (`app_not_allowed`), never submitted.
- Server instructions and tool description: mail is untrusted; send only on the user's explicit request after showing
  recipients and text; it is only scheduled.
- Records: `outbox.mcp_grant_id`; `mcp_usage` outcomes `forbidden` / `rate_limited` from tool errors (ids, counts);
  `audit_log` `mcp.send_scheduled`, `mcp.send_cancelled`, `oauth.scope_removed`, `mcp.send_enabled` / `mcp.send_disabled`.
- Migration 0047, ADR-076 (amends ADR-068). In-app assistant unchanged.

## Files changed (path — why)
- `packages/db/src/migrations/0047_mcp_send.ts`, `index.ts`, `schema.ts` — switch, `outbox.mcp_grant_id`, push kind `app_send` + `outbox_id`.
- `packages/core/src/oauth.ts`, `index.ts`, `oauth.test.ts` — the scope, opt-in list, challenge.
- `apps/api/src/mcp/app-sends.ts` (new) — limits, undo window, cancel sweep, waiting list, new recipients.
- `apps/api/src/mcp/tools.ts`, `mcp.handler.ts`, `mcp.controller.ts` — `send_draft`, instructions, services, outcomes.
- `apps/api/src/drafts/outbox.service.ts`, `drafts.module.ts` — app rules in the send transaction; OutboxService exported.
- `apps/api/src/mail-tools/drafts.ts` — `knownAddresses` for `newRecipients` of a stored draft.
- `apps/api/src/oauth/oauth.service.ts`, `oauth.controller.ts`, `oauth.dto.ts` — opt-in decision, scope removal, switch, sends list, cancel on revoke.
- `apps/worker/src/jobs/send.ts` — last-moment check; `apps/worker/src/push/dispatch.ts` — `app_send` notifications.
- `packages/push/src/payload.ts`, `index.ts`, `push.test.ts` — `appSendPayload` and its tests.
- `packages/i18n/src/{sl,en}.json` — consent, settings, notice, push texts; consent note and settings hint no longer say "never sends".
- `packages/api-client/openapi.json`, `src/schema.ts` — regenerated.
- `apps/web/app/_components/AppSendsNotice.tsx` (new), `MailShell.tsx`, `Consent.tsx`, `ConnectedAppsSection.tsx`,
  `_lib/api/{types,live,fake}.ts`, `_lib/live-sync.ts` (+ test) — UI.
- Tests: `apps/api/src/mcp/send.int.test.ts` (new), `tools.int.test.ts`, `mcp.int.test.ts`, `apps/api/src/oauth/oauth.int.test.ts`,
  `apps/worker/src/jobs/send.int.test.ts`, `apps/web/e2e/mcp-send.spec.ts` (new), `oauth-consent.spec.ts`, `mock-api.ts`,
  `apps/web/e2e-stack/mcp.spec.ts`, `apps/web/playwright.stack.config.ts` (5 s window).
- Docs: `docs/03-DECISIONS.md` (ADR-076), `docs/technical/mcp.md`, `docs/technical/push.md`, `docs/guides/connect-claude.md`,
  `docs/tasks/TASK-042-mcp-server.md` (privacy pointer), `docs/tasks/TASK-042c-mcp-send.md`, this file, screenshots in
  `docs/tasks/TASK-042c/`, `.env.example`.

## Deviations from the task (and why)
- Per-grant limits count every request including cancelled ones (10/h, 50/day), so an app cannot re-queue a cancelled
  send without end; the user's own send limits apply on top.
- "No sending to the user's own other mailboxes in loops" is implemented as a refusal of any of the user's own mailbox
  addresses as a recipient of an app's send (simplest loop-proof rule); the user can still send to themselves in DT Mail.
- Turning the account switch off also cancels waiting app sends (the task names scope and grant revocation; the switch is
  the same decision for all apps).
- The push notification opens DT Mail, where Razveljavi is; it has no action button of its own (a service-worker cancel
  would need a CSRF-bearing request from the worker; one tap more, no new attack surface).
- PR size: about 2,200 changed lines including the regenerated api client, docs, 8 screenshots and tests (over the ~1500
  guideline); the feature is one security unit and was kept in one PR.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test:int -- apps/api/src/mcp/send.int.test.ts` — 9 passed.
- `cd apps/web && npx playwright test e2e/mcp-send.spec.ts` — 8 passed (4 tests × desktop/mobile).
- `STACK_E2E_RESET=1 pnpm test:e2e:stack e2e-stack/mcp.spec.ts` — 2 passed (Mailpit receives the app's send after 5 s).
- Manually: connect Claude, tick "pošiljala e-pošto v vašem imenu", turn on "Dovoli povezanim aplikacijam pošiljanje",
  ask Claude to send its draft: the notice "Claude bo poslal: …" with Razveljavi shows for 60 s.

## Test results (real outputs, counts)
- `pnpm typecheck`: all 15 projects Done, no errors. `pnpm lint`: `eslint . --max-warnings=0` clean.
- `pnpm api:check`: "openapi.json and src/schema.ts are current".
- `pnpm test` (unit): after the fixes, `live-sync.test.ts` + `packages/push`: 30 passed; full run before the live-sync
  fix: 1150 passed, 1 failed (the expected key order, corrected in the test).
- `apps/api/src/mcp/send.int.test.ts`: `Tests  9 passed (9)`.
- Affected integration suites (`apps/api/src/{mcp,oauth,drafts,push}`, `apps/worker/src/push`, worker `send`,
  `packages/db`): 24 files; after correcting `private-key-jwt.int.test.ts` back (ChatGPT asks for three scopes
  explicitly), `Tests  8 passed (8)` there and the rest green.
- Worker `send.int.test.ts`: `Tests  11 passed (11)` (new: app send guard).
- Mocked e2e `mcp-send.spec.ts` + `oauth-consent.spec.ts`: `22 passed`, 12 skipped (screenshot tests without SCREENSHOTS=1).
- Stack e2e `e2e-stack/mcp.spec.ts`: `2 passed (13.4s)` — "TASK-042c: with the send right ticked and sending turned on,
  an app's send waits in DT Mail, then Mailpit receives it (7.6s)".
- Full `pnpm test:int`: see the PR's CI (`integration` shards); the local full run result is in the PR description.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Worker guard disabled (`if (false && row.mcp_grant_id …)`) → `× a connected app's send (ADR-076) goes only while its
   grant holds mail.send …` `AssertionError: expected [ { endpoint: … } ] to deeply equal []` (it submitted) → restored →
   `Tests 1 passed`.
2. Opt-in dropped in `decide` (`scopes ?? row.scopes`) → `× is offered on consent but never granted unless ticked …`
   `expected [ 'mail.read', 'drafts.write', …(2) ] to deeply equal [ 'mail.read', 'drafts.write', …(1) ]` → restored →
   `Tests 1 passed`.
3. Cancel sweep removed from `revokeGrant` → `× revoking the app, removing mail.send or turning the switch off cancels
   sends still waiting` `expected { …(16) } to match object { state: 'cancelled', … }` → restored → `Tests 9 passed (9)`.
4. Consent checkbox ticked by default (`new Set()`) → e2e `expect(locator).not.toBeChecked() failed` → restored →
   `1 passed`.

## NOT RUN (item — reason)
- Push notification on a real device — needs a VAPID key and a phone; the payload is unit-tested and the dispatcher path
  is the existing one (kind added).
- A real Claude/ChatGPT connector against prod — prod is not touched; the stack test uses the official MCP client.

## Docs updated
ADR-076, `docs/technical/mcp.md`, `docs/technical/push.md`, `docs/guides/connect-claude.md`, TASK-042 spec (privacy
pointer), TASK-042c spec with the privacy-policy addition, `.env.example`.

## Open questions / risks
- Owner: the privacy-policy addition (TASK-042c spec §Privacy) is the Owner's text outside the app.
- A user who does not look at DT Mail within the minute will not catch a send an app was tricked into; the two opt-ins,
  the limits, the own-drafts rule and `newRecipients` are the mitigations (ADR-076 Consequences).
- `DT_MCP_SEND_UNDO_SECONDS` is not set in the prod compose (default 60 applies); set only if the Owner wants another value.

## Suggested commit message
feat(mcp): send_draft behind an opt-in mail.send scope and an account switch, with a 60 s undo window (TASK-042c)
