import type { View } from "./api";

// Search in the web app (TASK-020-2): the query lives in the URL (`?q=`) of the current view's page, so Back/Forward
// and reload keep it. `q` present = the list shows search results (an empty `q` shows the empty state with hints);
// absent = the view's list. A thread opened from the results keeps `q`, so closing it returns to them.

/** Debounce of typing before the results (and the URL) follow. */
export const SEARCH_DEBOUNCE_MS = 300;

export interface ListLocation {
  view: View;
  mailboxId?: string | undefined;
  /** null = not searching. */
  q: string | null;
  thread?: string | undefined;
}

/** The page URL of a list location; parameter order is fixed (mailbox, q, thread). */
export function listHref({ view, mailboxId, q, thread }: ListLocation): string {
  const params = new URLSearchParams();
  if (mailboxId) params.set("mailbox", mailboxId);
  if (q !== null) params.set("q", q);
  if (thread) params.set("thread", thread);
  const qs = params.toString();
  return `/mail/${view}${qs ? `?${qs}` : ""}`;
}

/**
 * How typing `text` changes the URL: entering search is a new history entry (Back returns to the list), refining it
 * replaces the entry (Back does not step through every keystroke), nothing changes when the URL already says it.
 */
export function searchNavigation(current: string | null, text: string): "push" | "replace" | null {
  if (current === text) return null;
  return current === null ? "push" : "replace";
}

/** The browser's IANA time zone, for `before:`/`after:` (the api defaults to UTC). */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
