# TASK-038 — Four small follow-ups (sidebar, signature, toast, live drafts)
Depends on: TASK-033-3 (domain groups), TASK-037 (sender name), TASK-018/018b/018c (composer, send), TASK-017 (realtime)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-042, ADR-053), docs/technical/web.md, docs/technical/api.md §Sync,
`apps/web/app/_components/{Sidebar,Composer,RichEditor,Toaster}.tsx`, `apps/web/app/_lib/live-sync.ts`,
`apps/api/src/drafts/drafts.service.ts`, `apps/worker/src/jobs/send.ts`

## Goal
Owner feedback 2026-11-30, four small defects collected from earlier streams. None changes the product's shape.

## Scope
### 1. Sidebar footer is clipped (web)
Since the domain groups (#95) the whole sidebar was one scroller whose footer used `mt-auto`: with many mailboxes the
footer ("Sinhronizirano …", theme/locale, account, Odjava) was pushed below the fold at ~900 px.
- `Sidebar`: outer column `h-full min-h-0`; inner `data-testid="sidebar-scroll"` holds the lockup, compose button,
  folders and mailboxes (`flex-1 min-h-0 overflow-y-auto overscroll-contain`); the footer (`sidebar-footer`) is `shrink-0`
  with a top border and the safe-area bottom padding. The same component is the phone drawer, so it is fixed there too.
- The footer's own `border-t` inside `Account` moved to the footer wrapper (one divider).

### 2. Signature follows "Od" (web)
How it works today: `identities[].signatureHtml` (api, per mailbox) is put into the body of a *new* message once, as
`<p></p>` + signature, when the window opens. Nothing marks the block in the HTML (TipTap strips unknown wrappers), so
the block is found by value.
- `Composer` remembers `{ mailboxId, html }` of the signature as the editor serialised it right after creation (only
  for windows that inserted one: no stored draft, no reply/forward body).
- On a change of "Od": if the body still ends with exactly that html, the tail is replaced through the editor
  (`setContent(head + newSignature)`, one update event, so autosave stores it) and the remembered block becomes the new
  tail as serialised. Text above the signature is kept. If the tail differs (edited, deleted, moved) nothing but the
  sender changes, and the memory is dropped (the block is the user's now). Identity without a signature removes the block;
  switching back appends the old identity's again.
- Not covered by design: windows opened from a stored draft, reply or forward (the block there is not known; ADR not
  needed, the rule is "never touch what we did not insert").

### 3. Toast over the composer on phones (web)
The toast sat at `bottom-24` and overlapped the formatting row and "Pošlji" row of the full-screen composer.
- `Toaster`: bottom = `var(--dt-toast-bottom, 6rem + safe-area-inset-bottom)`, `z-50` (above the composer's `z-40`).
- `Composer` (phone, full screen only) publishes the bottom bar's height (+12 px) as `--dt-toast-bottom` on `<html>`
  with a `ResizeObserver` on `[data-compose-dock]` (formatting + send row, which already include the safe-area
  padding), and removes it on close. Desktop positions are unchanged.

### 4. Live drafts (api, worker, db, web) — ADR-053, migration 0031
- Migration `0031_draft_changes`: `changes_entity_check` also allows `'draft'`.
- api `DraftsService`: `recordChange({ entity: "draft", entityId: id, op })` in the transaction of create (upsert),
  update (upsert) and remove (delete). Worker `markSent`: delete change when the draft row is marked deleted.
- The change record has the id and op only. `GET /sync` serves it to the owner only; `ChangeDto.entity` enum and the
  generated client include `draft`.
- Web `invalidationKeys`: `draft` → `threads`, `views`, `folders` (Osnutki and its count).

## Decisions already made (do not re-decide)
- A new change entity (not reuse of `message`/`thread`: a draft is not a message row until the IMAP copy is synced).
- No content in the record; no collapsing of per-save changes.
- Migration 0031 and ADR-053. The migrator refuses an older-named migration after a newer one, so this PR merges first
  and takes 0031 (coordinator, 2026-11-30); stream A5 renumbers its own migration. ADR-052 stays reserved for A5.

## Tests
- Unit (web): `invalidationKeys([draft])` → threads, views, folders.
- Integration (api): create, update, delete each record one `draft` change for the owner; ids only (no subject/text
  in the serialised rows); user B has none, also through `GET /sync`; a rejected stale save records nothing.
- Integration (worker): a completed send records one `draft` delete for the draft id.
- E2E (mock api): sidebar at 900 and 600 px (desktop and phone drawer), 6 domains / 15 mailboxes, all groups open: footer
  inside the viewport, list scrolls (scrollHeight > clientHeight at 600), last mailbox reachable. Signature: swap and
  swap back, text above kept, saved with the draft; edited block kept; deleted block not brought back. Toast on a phone:
  clear of the bottom bar.
- Screenshots before/after in `docs/tasks/TASK-038/`.
- Design review of 1 and 3 (screenshots, independent reader).

## Left out
Nothing: the live-drafts item was the largest but smaller than the rest of the web work combined.
