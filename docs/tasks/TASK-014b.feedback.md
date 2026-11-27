# TASK-014b feedback
Status: DONE — Built (web shell on the live API, sign-in and sign-out).

## Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (lead session, stream C).
- Code review (Review round 1) — high — yes (fresh context, ran the suites).
- Design review of the sign-in page (2 rounds) — high — yes (screenshots + spec only).

## Pipeline (CI duration, deploy duration, runs triggered)
- PR run: see the PR (verify, integration, e2e, images). No deploy (ADR-019).

## What I implemented
- `MailApi` on generated types; `createLiveApi` (same origin, CSRF token from `/me`/sign-in on mutations, `ApiError`
  with status and code). The fake stays for `NEXT_PUBLIC_DT_API=fake` builds; fixtures shared with e2e.
- `/sign-in` (A · Papir): address + password, show/hide password, error per code, theme and language preferences,
  signed-in visitors redirected; `safeNext` for the return path.
- Shell: 401 → `/sign-in?next=…`, no retry on 401, nothing rendered before the first `/me` answer; sidebar account
  row with "Odjava" that only leaves the app after the server confirmed.
- `next.config.ts`: `DT_API_ORIGIN` rewrite in the dev-server phase only.
- Token `field` (input borders ≥ 3:1). `Preferences` moved to its own component (shell + sign-in).
- E2E on the live client with `/api/v1` mocked in the browser (`e2e/mock-api.ts`).

## Files changed (path — why)
- `apps/web/app/_lib/api/{types,live,fake,fixtures,index}.ts`, `fake.test.ts` — API seam and tests.
- `apps/web/app/_lib/auth.ts`, `auth.test.ts` — session gate, safe return path.
- `apps/web/app/_components/{SignIn,Preferences,Sidebar,MailShell,Providers}.tsx`, `app/sign-in/page.tsx`, `globals.css`.
- `apps/web/next.config.ts`, `package.json` (`@dt-mail/api-client`), `e2e/{shell,screenshots}.spec.ts`, `e2e/mock-api.ts`.
- `packages/tokens/src/index.ts` (+ test), `packages/i18n/src/{sl,en}.json`.
- Docs: `docs/technical/web.md`, `docs/design/DESIGN.md`, this spec + feedback, sign-in screenshots in `docs/tasks/TASK-014/`.

## Deviations from the task (and why)
- `/folders` and `/identities` exist but are not used yet: the sidebar shows unified views (TASK-015 adds per-mailbox
  folders), identities belong to compose (TASK-018).

## New dependencies (package@version — why)
None (`@dt-mail/api-client` is a workspace package).

## How to verify (command — expected result)
- `pnpm build && pnpm test:e2e` — 25 passed, 31 skipped (layout-specific and opt-in screenshot specs).
- With the local stack: `pnpm env:up`, api on 3001, `DT_API_ORIGIN=http://localhost:3001 pnpm --filter @dt-mail/web dev`,
  sign in with a seeded test mailbox → shell with real counts.

## Test results (real outputs, counts)
```
pnpm lint      → exit 0
pnpm typecheck → exit 0
pnpm test      → Tests 244 passed (244)
pnpm test:sh   → server-doc.test: all passed
pnpm build     → exit 0
pnpm api:check → openapi.json and src/schema.ts are current
pnpm test:int  → Test Files 22 passed (22), Tests 196 passed (196)
pnpm test:e2e  → 31 skipped, 25 passed (sign-out test repeated 8× after a timing fix: 8 passed)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Sign-out without the CSRF header → `✘ sign-out sends the CSRF token and returns to sign-in` /
   `- "fixture-csrf-token" + null` → restored → `17 passed` (before review fixes).
2. Session gate as first written for review finding 2 (`me.isPending || signedOut`) → the error-state e2e failed on
   both layouts with a blank page: an errored `/me` refetched by a newly mounted observer goes back to `pending`
   (TanStack Query v5) and the shell unmounted in a loop → gate waits only for the first answer → `25 passed`.

## Flaky test found and fixed
- `sign-out sends the CSRF token…` failed 1 in 5 runs: the sign-in page's own `/me` check answers 401 after sign-out
  and the browser sometimes logged it before the test ended. Expected behaviour; the test now allows that 401.

## Review round 1
Code review (fresh context): 1 Medium, 7 Low — all fixed:
1. Medium — sign-out could fail silently (no CSRF token after a reload, or network error) and leave the cookie valid →
   token fetched first, success only on 2xx/401, error shown otherwise; e2e "a failed sign-out says so".
2. Low — gate comment vs code; signed-out visitors briefly saw the shell → nothing rendered before the first answer.
3. Low — errors branched on status → branch on code; network failure → unreachable; e2e for 429, 503, network, other.
4. Low — rewrite baked into builds when the variable was set → dev-server phase only.
5. Low — sign-in prerendered blank (Suspense without fallback) → `next` read at submit, form prerendered, `method=post`.
6. Low — `safeNext` accepted unknown views → `isView`.
7. Low — signed-in users saw the form again → redirected to `next`; e2e.
8. Low — e2e gaps → 401 not retried (counted), cross-user data, password toggle, error messages.

Design review of the sign-in page, round 1: FAIL (field borders ~1.3:1, no preferences, composition, mobile sizes,
labels) → all five fixed: `field` token (3.5:1 / 3.75:1, unit test), preferences footer, optical placement, mobile
wordmark at 1× and 48 px controls, "Prijavi se" + show/hide + `inputMode`. Round 2: **PASS** (all five done), three
Medium notes fixed: wordmark at 1× on desktop with a 32 px heading, preference segments 44 px tall on mobile, block
anchored from the top so an error line no longer shifts it (the lighter button in the error shot was the hover state).

## NOT RUN (item — reason)
- Sign-in against the real api in e2e — CI's e2e job has no api; covered by the api's own sign-in integration tests and
  the mocked contract here.

## Docs updated
`docs/technical/web.md`, `docs/design/DESIGN.md` (`field` token), `docs/tasks/TASK-014b-live-shell.md`.

## Open questions / risks
- The first paint of the shell waits for `/me` (one request); acceptable now, revisit with the offline shell (TASK-022).
