# TASK-080 — Search in the open folder

**Owner (2026-12-24):** "ej iskalnik za maile, tud če grem v poslano, mapico, mi išče po vseh". A search started in Sent
or in a user folder searched every folder (ADR-043); in a user folder it even fell back to the Inbox.

## Scope (api + web, no migration) — ADR-090
- `GET /search?view=&folderId=&unread=`: only what that view lists, resolved by `viewScope` like `GET /threads`.
- Web: every search sends the open view (Unread = Inbox + unread, a user folder its id). Header line "Samo v »X«" with
  "Išči v vseh mapah" (`all=1`), and back. Scoped results act as the view's rows; the sidebar keeps the view marked.
- The search field and leaving the search keep a user folder's `folder` in the URL.

## Tests
- `apps/api/src/search/search.int.test.ts`: every view (Sent, Inbox, Archive, Drafts, Trash, Junk, a user folder,
  Starred, Unread, Snoozed), operators inside a view, another user's folder 404, validation.
- `apps/web/e2e/search.spec.ts`: Sent scoped and widened and back, a user folder, no results in a view.
- `apps/web/app/_lib/search.test.ts`: `listHref` with `all` and `folder`.

## Must not touch
Search language and index (ADR-043), assistant and MCP search (they keep every folder).
