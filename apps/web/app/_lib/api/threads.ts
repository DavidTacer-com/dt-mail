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

/** Whether a thread still belongs in `view` after `action` (removed from the list optimistically if not). */
export function staysInView(view: View, action: ThreadAction): boolean {
  switch (action) {
    case "archive":
      return view === "archive" || view === "starred" || view === "sent";
    case "trash":
      return view === "trash";
    case "spam":
      return view === "junk";
    case "moveToInbox":
      return view !== "archive" && view !== "trash" && view !== "junk";
    case "untrash":
      return view !== "trash";
    case "notSpam":
      return view !== "junk";
    case "unstar":
      return view !== "starred";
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
