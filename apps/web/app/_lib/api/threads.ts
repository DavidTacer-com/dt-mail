import type { View } from "./types";

/**
 * Thread endpoints as agreed with the coordinator (stream C → B2, TASK-031, 2026-11-27). Not in the generated client
 * yet: when TASK-031 lands, these types are replaced by `components["schemas"][…]` and the live calls by the typed
 * client. Times are ISO 8601 strings.
 */
export interface Address {
  name: string | null;
  address: string;
}

/** GET /api/v1/threads → items */
export interface ThreadSummary {
  id: string;
  mailboxId: string;
  subject: string;
  snippet: string;
  lastMessageAt: string;
  messageCount: number;
  unreadCount: number;
  draftCount: number;
  flagged: boolean;
  hasAttachments: boolean;
  participants: (Address & { isSelf: boolean })[];
  folderIds: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ThreadQuery {
  view: View;
  mailboxId?: string | undefined;
  unread?: boolean | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export const threadActions = [
  "markRead", "markUnread", "star", "unstar", "archive", "moveToInbox", "trash", "untrash", "spam", "notSpam",
] as const;
export type ThreadAction = (typeof threadActions)[number];

/** The action that undoes `action` (undo = the client sends the inverse, agreed with the coordinator). */
export const inverseAction: Record<ThreadAction, ThreadAction> = {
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
export type Location = "inbox" | "archive" | "trash" | "junk";

/** The location each move action leads to. */
export const MOVES: Partial<Record<ThreadAction, Location>> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "inbox", spam: "junk", notSpam: "inbox",
};

/**
 * View membership, shared by the optimistic update and the fake store (so they cannot disagree): inbox, archive,
 * trash and junk are locations; starred, sent and drafts are properties of threads outside trash and junk.
 */
export function inView(view: View, t: { location: Location; flagged: boolean; sent: boolean; draftCount: number }): boolean {
  const live = t.location !== "trash" && t.location !== "junk";
  switch (view) {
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

/** Whether a thread listed in `view` is still there after `action` (removed from the list optimistically if not). */
export function staysInView(view: View, action: ThreadAction): boolean {
  const target = MOVES[action];
  if (target) {
    if (view === "inbox" || view === "archive" || view === "trash" || view === "junk") return target === view;
    return target !== "trash" && target !== "junk"; // starred, sent, drafts: only trash and junk take a thread out
  }
  return !(view === "starred" && action === "unstar");
}

/**
 * The action that undoes `action` on a thread taken from `view`. Moves go back to the view's location (a spam thread
 * deleted from Junk goes back to Junk, not to the Inbox); flag changes are reversed. For starred, sent and drafts the
 * previous location is not known on the client, so a move is reversed by its inverse.
 */
export function undoAction(view: View, action: ThreadAction): ThreadAction {
  if (MOVES[action]) {
    const back: Partial<Record<View, ThreadAction>> = { inbox: "moveToInbox", archive: "archive", trash: "trash", junk: "spam" };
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
