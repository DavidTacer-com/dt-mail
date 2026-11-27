# TASK-014b — Shell on the live API, sign-in and sign-out
Depends on: TASK-014, TASK-007-1 (web sign-in), TASK-030 part b (`/me` theme, `/mailboxes`, `/views`)
Read first: docs/technical/web.md, docs/technical/api.md §Auth and §Account endpoints, ADR-013, ADR-026

## Goal
The web app runs on the real API: a signed-out visitor sees a sign-in page (mailbox address and password), the shell
shows the user's real mailboxes, counts and tenant theme, and the user can sign out.

## Scope
### 1. API seam (`apps/web/app/_lib/api`)
- Types from the generated client (`MeDto`, `MailboxDto`, `ViewDto`, `SignInResponseDto`); `ApiError(status, code)`.
- `createLiveApi(origin)`: `/me` (keeps `csrfToken`), `/mailboxes`, `/views`, `POST /auth/sign-in`, `POST /auth/sign-out`
  with `X-CSRF-Token`. Same origin; `DT_API_ORIGIN` rewrite for `next dev` only.
- The fake stays for builds with `NEXT_PUBLIC_DT_API=fake`; fixtures shared with e2e.
### 2. Auth UI
- `/sign-in` page (direction A · Papir); errors per code: 401 wrong credentials, 429 too many attempts, 503 server
  unreachable, else generic. After success: `?next=` if it is `/mail/<view>`, else `/mail/inbox`.
- Shell: a 401 on `/me` → `/sign-in?next=<path>`; 401 is not retried. Sidebar shows the account address and "Odjava".
### 3. E2E
- Run the live client against `page.route` mocks of `/api/v1`; sign-in flow tests.

## Decisions already made (do not re-decide)
- Cookie session + CSRF header for the web (TASK-007, api.md §Auth); tenant tokens validated and theme-scoped (ADR-026).

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new (`@dt-mail/api-client` is a workspace package).

## Acceptance criteria
- E2E: signed-out → sign-in → back to the requested view; wrong password shows the error; sign-out sends the CSRF
  token; outside `next` ignored; shell tests pass on the live client.
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
- Feedback written; `web.md` updated.
