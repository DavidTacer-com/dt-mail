import type { ContactSuggestion } from "./api/types";
import type { Recipient } from "./compose";

// Recipient suggestions in the composer (TASK-039): the pure parts. The field (`RecipientField`) fetches
// `GET /contacts/suggest` after a short pause and shows the result as a combobox.

/** Typing pauses this long before a request goes out. */
export const SUGGEST_DEBOUNCE_MS = 120;
/** Suggestions shown at most. */
export const SUGGEST_SHOWN = 8;
/** The api's own maximum. */
export const SUGGEST_API_MAX = 20;

/**
 * The text to look suggestions up for, or null when none: at least one character, and not an entry that is being
 * written out as `Name <address>` or is a list (those commit as typed). Longer than the api accepts is cut.
 */
export function suggestQuery(text: string): string | null {
  const q = text.trim();
  if (!q || /[<>,;\n]/.test(q)) return null;
  return q.slice(0, 200);
}

/**
 * How many to ask for: what is shown plus what is hidden because it is already a recipient, so hiding never leaves
 * the list short while the api has more.
 */
export function suggestLimit(takenCount: number): number {
  return Math.min(SUGGEST_API_MAX, SUGGEST_SHOWN + takenCount);
}

/** The suggestions without the recipients already in To, Cc or Bcc (addresses compare case-insensitively), at most `SUGGEST_SHOWN`. */
export function visibleSuggestions(items: readonly ContactSuggestion[], taken: readonly Recipient[]): ContactSuggestion[] {
  const used = new Set(taken.map((r) => r.address.toLowerCase()));
  return items.filter((s) => !used.has(s.address.toLowerCase())).slice(0, SUGGEST_SHOWN);
}

/** The highlighted row after an arrow key; -1 = none. Down from none or the last row wraps to the first, up to the last. */
export function moveActive(active: number, key: "ArrowDown" | "ArrowUp", count: number): number {
  if (count <= 0) return -1;
  if (key === "ArrowDown") return active < 0 || active >= count - 1 ? 0 : active + 1;
  return active <= 0 ? count - 1 : active - 1;
}

/** A suggestion as a recipient chip: the name when it has one, else the address. */
export function suggestionRecipient(s: ContactSuggestion): Recipient {
  return { name: s.name, address: s.address, valid: true };
}
