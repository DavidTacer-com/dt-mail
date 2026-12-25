import type { ApiView, View } from "./types";

import type { components } from "@dt-mail/api-client";

/**
 * Thread endpoints. `GET /threads` is in the generated client (TASK-031-1); `POST /threads/actions` is agreed with
 * the coordinator (2026-11-27) and not built yet, so its call uses plain fetch with the same conventions.
 */
export type ThreadSummary = components["schemas"]["ThreadSummaryDto"];
export type Address = components["schemas"]["ParticipantDto"];

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ThreadQuery {
  view: View;
  mailboxId?: string | undefined;
  /** A domain group (ADR-049): the user's mailboxes in this domain; not with `mailboxId`. */
  domain?: string | undefined;
  unread?: boolean | undefined;
  /** `view: "folder"` only: the user folder (TASK-067). */
  folderId?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

/** The api query of a page: the Unread view is the Inbox with `unread=true` (ADR-041). */
export function apiQuery(query: ThreadQuery): Omit<ThreadQuery, "view"> & { view: ApiView } {
  const { view, ...rest } = query;
  return view === "unread" ? { ...rest, view: "inbox", unread: true } : { ...rest, view };
}

/**
 * The domain of an address (after the last `@`), lower-cased: the grouping key of the switcher (TASK-033-3) and the
 * api's `domain=` scope (ADR-049, the same rule on the server).
 */
export const domainOf = (address: string) =>
  address
    .slice(address.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();

/** `GET /search` (TASK-020): words and operators in `q`; `tz` is the IANA zone of `before:`/`after:` dates. */
export interface SearchQuery {
  q: string;
  mailboxId?: string | undefined;
  domain?: string | undefined;
  /** Only in this view (TASK-080); omitted = every folder but Trash and Spam. */
  view?: View | undefined;
  /** The user folder of `view` folder. */
  folderId?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
  tz?: string | undefined;
}

/**
 * Whether a thread found by a search stays in the results after `action`: the search leaves out Trash and Spam
 * (ADR-043), so only moves there take it out; the refetch that follows every action settles the rest.
 */
export function staysInSearch(action: ThreadAction): boolean {
  const target = MOVES[action];
  return target !== "trash" && target !== "junk";
}

export const threadActions = [
  "markRead", "markUnread", "star", "unstar", "archive", "moveToInbox", "trash", "untrash", "spam", "notSpam", "deleteForever", "discardDrafts",
] as const;
export type ThreadAction = (typeof threadActions)[number];
/**
 * Every action but `deleteForever` (TASK-023-1) and `discardDrafts` (TASK-018h), which remove the threads' Trash copies
 * or drafts for good: no undo exists.
 */
export type ReversibleAction = Exclude<ThreadAction, "deleteForever" | "discardDrafts">;
export const isReversible = (action: ThreadAction): action is ReversibleAction => action !== "deleteForever" && action !== "discardDrafts";
/** Actions that cannot be undone ask first (a confirm dialog). */
export const isFinal = (action: ThreadAction): action is "deleteForever" | "discardDrafts" => !isReversible(action);

/** The action that undoes `action` (undo = the client sends the inverse, agreed with the coordinator). */
export const inverseAction: Record<ReversibleAction, ReversibleAction> = {
  markRead: "markUnread",
  markUnread: "markRead",
  star: "unstar",
  unstar: "star",
  archive: "moveToInbox",
  moveToInbox: "archive",
  trash: "untrash",
  untrash: "trash",
  spam: "notSpam",
  notSpam: "spam",
};

/** Where a thread lives (the server keeps this; the list only knows the view it came from). */
export type Location = "inbox" | "archive" | "trash" | "junk" | "folder";

/** The location each move action leads to. */
export const MOVES: Partial<Record<ThreadAction, Location>> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "inbox", spam: "junk", notSpam: "inbox",
};

/**
 * View membership, shared by the optimistic update and the fake store (so they cannot disagree): inbox, archive,
 * trash and junk are locations; starred, sent and drafts are properties of threads outside trash and junk.
 */
export function inView(view: View, t: { location: Location; flagged: boolean; sent: boolean; draftCount: number; unreadCount: number; snoozedUntil?: string | null }): boolean {
  const live = t.location !== "trash" && t.location !== "junk";
  // Snoozed (TASK-059): out of the Inbox (and Unread) until it wakes, listed in Snoozed wherever it lives but Trash and Junk.
  const snoozed = !!t.snoozedUntil;
  switch (view) {
    case "inbox":
      return t.location === "inbox" && !snoozed;
    case "unread":
      return t.location === "inbox" && !snoozed && t.unreadCount > 0;
    case "snoozed":
      return live && snoozed;
    case "starred":
      return live && t.flagged;
    case "sent":
      return live && t.sent;
    case "drafts":
      return live && t.draftCount > 0;
    default:
      return t.location === view;
  }
}

/**
 * Whether a thread listed in `view` is still there after `action` (removed from the list optimistically if not).
 * Unread is the Inbox's: a move out of the Inbox removes the thread, marking it read keeps it until the user leaves
 * the view (Gmail; `unread-view.ts`).
 */
export function staysInView(view: View, action: ThreadAction): boolean {
  // Delete forever takes only the Trash copies; a thread listed elsewhere keeps its other copies there.
  if (action === "deleteForever") return view !== "trash";
  // Discarding drafts takes only the drafts (TASK-018h): the conversation stays in every other view.
  if (action === "discardDrafts") return view !== "drafts";
  const target = MOVES[action];
  if (target) {
    if (view === "unread") return target === "inbox";
    if (view === "inbox" || view === "archive" || view === "trash" || view === "junk") return target === view;
    // A user folder (TASK-067): every move takes the conversation out of it.
    if (view === "folder") return false;
    return target !== "trash" && target !== "junk"; // starred, sent, drafts: only trash and junk take a thread out
  }
  return !(view === "starred" && action === "unstar");
}

/**
 * The action that undoes `action` on a thread taken from `view`. Moves go back to the view's location (a spam thread
 * deleted from Junk goes back to Junk, not to the Inbox); flag changes are reversed. For starred, sent and drafts the
 * previous location is not known on the client, so a move is reversed by its inverse.
 */
export function undoAction(view: View, action: ReversibleAction): ReversibleAction {
  if (MOVES[action]) {
    const back: Partial<Record<View, ReversibleAction>> = { inbox: "moveToInbox", unread: "moveToInbox", archive: "archive", trash: "trash", junk: "spam" };
    return back[view] ?? inverseAction[action];
  }
  return inverseAction[action];
}

/** Whether `action` changes this thread at all (undo is sent only for the threads that changed). */
export function changes(thread: ThreadSummary, action: ThreadAction): boolean {
  switch (action) {
    case "markRead":
      return thread.unreadCount > 0;
    case "markUnread":
      return thread.unreadCount === 0;
    case "star":
      return !thread.flagged;
    case "unstar":
      return thread.flagged;
    default:
      return true;
  }
}

/** The local effect of an action on a summary (optimistic update; the server answer replaces it). */
export function applyAction(thread: ThreadSummary, action: ThreadAction): ThreadSummary {
  switch (action) {
    case "markRead":
      return { ...thread, unreadCount: 0 };
    case "markUnread":
      return { ...thread, unreadCount: Math.max(1, thread.unreadCount) };
    case "star":
      return { ...thread, flagged: true };
    case "unstar":
      return { ...thread, flagged: false };
    default:
      return thread;
  }
}
