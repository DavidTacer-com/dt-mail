import type { View } from "./api";

// Search in the web app (TASK-020-2): the query lives in the URL (`?q=`) of the current view's page, so Back/Forward
// and reload keep it. `q` present = the list shows search results (an empty `q` shows the empty state with hints);
// absent = the view's list. A thread opened from the results keeps `q`, so closing it returns to them. A search covers
// only the open view (TASK-080: Sent searches Sent, a user folder that folder); `all=1` widens it to every folder.

/** Debounce of typing before the results (and the URL) follow. */
export const SEARCH_DEBOUNCE_MS = 300;

export interface ListLocation {
  view: View;
  mailboxId?: string | undefined;
  /** A domain group (TASK-035-2): the user's mailboxes in this domain. Never together with `mailboxId`. */
  domain?: string | undefined;
  /** `view: "folder"` (TASK-067): the user folder, in the mailbox `mailboxId`. */
  folder?: string | undefined;
  /** null = not searching. */
  q: string | null;
  /** With `q`: search every folder instead of the open view only (TASK-080). */
  all?: boolean | undefined;
  thread?: string | undefined;
  /** One message of `thread` (TASK-051): the conversation shows just that message; a sub-row of the list opens it. */
  message?: string | undefined;
}

/** The page URL of a list location; parameter order is fixed (mailbox or domain, folder, q, all, thread, message). */
export function listHref({ view, mailboxId, domain, folder, q, all, thread, message }: ListLocation): string {
  const params = new URLSearchParams();
  if (mailboxId) params.set("mailbox", mailboxId);
  else if (domain) params.set("domain", domain);
  if (view === "folder" && folder) params.set("folder", folder);
  if (q !== null) params.set("q", q);
  if (q !== null && all) params.set("all", "1");
  if (thread) params.set("thread", thread);
  if (thread && message) params.set("message", message);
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

const FIELD = /^(subject):/i;
const OPERATOR = /^[a-z]+:/i;

/**
 * The words a row marks as matched: bare words and quoted phrases (split into words) and `subject:` values; not
 * negated terms or other operators (their matches are not in the visible text, or not words at all).
 */
export function matchWords(q: string): string[] {
  const words: string[] = [];
  for (const m of q.matchAll(/(-?)(?:([a-z]+:)?"([^"]*)"?|(\S+))/gi)) {
    if (m[1]) continue;
    const op = m[2];
    const raw = m[3] ?? m[4] ?? "";
    if (op && !FIELD.test(op)) continue;
    const value = !op && !m[3] && OPERATOR.test(raw) ? (FIELD.test(raw) ? raw.replace(FIELD, "") : "") : raw;
    for (const w of value.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 2) words.push(w);
  }
  return [...new Set(words.map(fold))];
}

/** Lower case without diacritics, as the api compares (unaccent). */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** `text` cut into parts, `hit` where a word starts (diacritics and case ignored; a word also matches as a prefix). */
export function markMatches(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  if (!words.length || !text) return [{ text, hit: false }];
  // Folded text with, per folded character, the index of the original character it came from.
  let folded = "";
  const from: number[] = [];
  [...text].reduce((at, ch) => {
    const f = fold(ch);
    for (const c of f) {
      folded += c;
      from.push(at);
    }
    return at + ch.length;
  }, 0);
  const hits = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    for (let i = folded.indexOf(w); i !== -1; i = folded.indexOf(w, i + 1)) {
      // Only at the start of a word (as the index matches words and prefixes, not inner parts).
      if (i > 0 && /[\p{L}\p{N}]/u.test(folded[i - 1]!)) continue;
      const start = from[i]!;
      const end = i + w.length < from.length ? from[i + w.length]! : text.length;
      for (let k = start; k < end; k++) hits[k] = true;
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let k = 0; k < text.length; k++) {
    const last = parts.at(-1);
    if (last && last.hit === hits[k]) last.text += text[k];
    else parts.push({ text: text[k]!, hit: hits[k]! });
  }
  return parts;
}
