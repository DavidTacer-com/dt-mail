# TASK-018-UI — Composer and drafts (web)
Depends on: TASK-016 (thread view), TASK-018-1 (drafts and uploads API, PR #48), TASK-018-2 (drafts to IMAP, PR #52)
Read first: docs/technical/api.md §Drafts and uploads; docs/technical/web.md; docs/01-PRODUCT-SPEC.md §Compose;
ADR-002, ADR-013, ADR-025, ADR-030

## Goal
The user writes a new message, a reply, reply all or forward in a docked composer; the draft saves itself to the server
(and from there to the mailbox's IMAP Drafts folder) and can be reopened. Sending comes with TASK-019.

## Scope
### 1. Windows
- "Novo sporočilo" (sidebar), "Novo" (phone), Odgovori / Odgovori vsem / Posreduj on the latest message of a
  conversation, "Nadaljuj z urejanjem" on a draft message with a `draftId`.
- ≥ 768 px: new messages and reopened drafts docked bottom right, several side by side (at most 3), minimise, expand;
  replies and forwards written under their conversation in the reading pane (send row sticky at the pane's bottom),
  docked when that conversation is closed. Below 768 px the newest window takes the screen (page behind inert).
- Escape / "Shrani in zapri" saves and closes; discard deletes the draft.
### 2. Fields
- From: identities (`GET /identities`), the thread's mailbox for replies, else the default.
- To, Cc, Bcc: chips; pasted lists; invalid addresses marked, kept in the field and never sent (api rule copied).
- Subject; body in TipTap (ADR-030) with a mail-only toolbar; links http/https/mailto only.
- Attachments: `POST /uploads`, shown with name and size, removable; 25 MB in total checked before uploading; failed
  uploads shown on the file.
- A new message starts with the identity's signature (`signatureHtml`, when the api has one).
### 3. Autosave
- After 1.5 s without changes; one request at a time; create once something is typed, then update with `version`.
- 409: banner, nothing saved until "Naloži novejšo" or "Obdrži mojo". Server errors: retry after 5 s. 400: message.
- Unsaved changes ask before the page is left; a window that cannot save does not close.
### 4. Reply and forward
- Reply: Reply-To, else From; to one's own message: its recipients. Reply all: plus To and Cc without own addresses
  and duplicates. Subject `Re:` / `Fwd:` once. The body quotes the original (header "Od: name, date").

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
TipTap (`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/core` 3.33.1) — Owner approved 2026-11-27.

## Tests
- Unit (`compose.test.ts`): address rule, recipient parsing, subjects, reply / reply all / forward set-up, draft body,
  links.
- E2E (`compose.spec.ts`, desktop + phone): autosave (one create, then versioned updates, CSRF, formatting, only valid
  recipients), untouched message not saved, close and reopen a draft, reply/forward set-up and linking, attachments
  (upload, remove, too large, failed), conflict (both choices, nothing saved meanwhile), save failure and retry, discard,
  links, send notice, layout (docked, several windows, minimise, phone full screen).

## Acceptance criteria
- A draft written in the web app is stored through the api (and so reaches IMAP Drafts via TASK-018-2) and reopens with
  its fields; the IMAP check against a real server waits for the local web-against-api recipe (TASK-012).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
