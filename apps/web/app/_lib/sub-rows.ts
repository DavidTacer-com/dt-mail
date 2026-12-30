import { create } from "zustand";

// Conversations in the list (TASK-051): a thread with more than one message expands into its messages, newest first,
// like Outlook. The rows come from the thread's own detail (`GET /threads/{id}`, already scoped to the caller), so a
// long conversation opens at one message without scrolling to it. Pure helpers here (unit tested) and the session's
// expanded state.

/** The parts of a message the sub-row shows (the `MessageMeta` fields it reads). */
export interface SubRowSource {
  id: string;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  isSelf: boolean;
  sentAt: string | null;
  receivedAt: string;
  snippet: string | null;
  from: { name: string | null; address: string } | null;
}

export interface SubRow {
  id: string;
  /** Sender's name (else address); null without a sender (the row says "jaz" for one's own message). */
  who: string | null;
  own: boolean;
  unread: boolean;
  /** Starred on its own (TASK-082): the conversation is starred while any of its messages is. */
  starred: boolean;
  /** "draft" and "sent" are badged; a received message has none. */
  badge: "draft" | "sent" | null;
  snippet: string;
  at: string;
}

/** A conversation row has a chevron when it holds more than one message. */
export const expandable = (messageCount: number) => messageCount > 1;

/** The messages as sub-rows, newest first (the detail lists them oldest first). */
export function subRows(messages: readonly SubRowSource[]): SubRow[] {
  return messages
    .map((m, i) => ({ m, i, at: m.sentAt ?? m.receivedAt }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.i - a.i)
    .map(({ m, at }) => ({
      id: m.id,
      who: m.from?.name?.trim() || m.from?.address || null,
      own: m.isSelf,
      unread: !m.seen,
      starred: m.flagged,
      badge: m.draft ? "draft" : m.isSelf ? "sent" : null,
      snippet: (m.snippet ?? "").trim(),
      at,
    }));
}

const KEY = "dt.expanded";

function load(): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function save(ids: Set<string>) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify([...ids].slice(-500)));
  } catch {
    /* kept for this page only */
  }
}

interface ExpandState {
  ids: Set<string>;
  /** Read from sessionStorage once the page is in the browser (the server render starts empty). */
  hydrated: boolean;
  hydrate: () => void;
  set: (threadId: string, open: boolean) => void;
}

/** Which conversations the user expanded, for this browser session (sessionStorage; a new tab starts collapsed). */
export const useExpanded = create<ExpandState>((set, get) => ({
  ids: new Set(),
  hydrated: false,
  hydrate: () => {
    if (!get().hydrated) set({ ids: load(), hydrated: true });
  },
  set: (threadId, open) => {
    const ids = new Set(get().ids);
    if (open) ids.add(threadId);
    else ids.delete(threadId);
    save(ids);
    set({ ids, hydrated: true });
  },
}));
