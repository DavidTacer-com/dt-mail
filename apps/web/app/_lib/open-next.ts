import { create } from "zustand";

// What opens after the open conversation leaves the list (TASK-035-1; rules in docs/tasks/TASK-035-1-open-next.md): the thread below
// it, or the one above when it was the last, as in Gmail and Outlook. The list publishes its order here; the toolbar,
// hover actions, the bulk bar and emptying Trash read it at the moment of the action, before the rows go.

/**
 * The thread to open after `removed` left the list `order` (top to bottom, as shown):
 * - `undefined`: the open thread is not among them (or nothing is open), nothing changes;
 * - a thread id: the first remaining thread below the open one, else the nearest remaining one above it;
 * - `null`: nothing remains, the reading pane shows its empty state.
 * An open thread that is not in `order` (not loaded, or already gone) counts as removed only when it is in `removed`;
 * then the first remaining thread of the list opens.
 */
export function nextOpen(order: readonly string[], openId: string | undefined, removed: Iterable<string>): string | null | undefined {
  const gone = new Set(removed);
  if (!openId || !gone.has(openId)) return undefined;
  const at = order.indexOf(openId);
  const left = (i: number) => !gone.has(order[i]!);
  for (let i = at + 1; i < order.length; i++) if (left(i)) return order[i]!;
  for (let i = (at === -1 ? order.length : at) - 1; i >= 0; i--) if (left(i)) return order[i]!;
  return null;
}

interface ListOrder {
  /** The current list's thread ids, top to bottom (empty while no list is shown). */
  ids: string[];
  setIds: (ids: string[]) => void;
  /**
   * A row that should take keyboard focus once it is shown (`"title"`: the list title): set by an advance, taken by
   * the list when the row is in view (below 1280 px the list is hidden until the conversation closes).
   */
  focus: string | null;
  setFocus: (focus: string | null) => void;
  /** The thread opened by an advance: its view leaves focus in the list instead of moving it to the subject. */
  advanced: string | null;
  setAdvanced: (id: string | null) => void;
  /**
   * The thread the app opened by itself after an action took the open one out of the list (not the list's arrows): its
   * view does not mark it read until the reader does something in it (TASK-058). Taken (cleared) by that view.
   */
  autoOpened: string | null;
  setAutoOpened: (id: string | null) => void;
  /**
   * The conversation the shell is moving away from: its view stops fetching (the refetch after the action would ask
   * for a thread that may be gone, e.g. deleted forever) until the navigation has replaced it.
   */
  leaving: string | null;
  setLeaving: (id: string | null) => void;
}

export const useListOrder = create<ListOrder>((set) => ({
  ids: [],
  setIds: (ids) => set({ ids }),
  focus: null,
  setFocus: (focus) => set({ focus }),
  advanced: null,
  setAdvanced: (advanced) => set({ advanced }),
  autoOpened: null,
  setAutoOpened: (autoOpened) => set({ autoOpened }),
  leaving: null,
  setLeaving: (leaving) => set({ leaving }),
}));

/** Side by side (list and reading pane, `xl`): the next thread opens. Narrower, the list comes back instead. */
export const SIDE_BY_SIDE = "(min-width: 1280px)";

/**
 * Where the shell goes after `removed` left the list: `{ open }` the next thread (side by side), `{ close }` back to the
 * list (single pane, or nothing left), or null when the open thread was not removed. `focus` is the row that takes
 * keyboard focus (the next thread's row, the list title when none is left).
 */
export function advancePlan(order: readonly string[], openId: string | undefined, removed: Iterable<string>, sideBySide: boolean): { open: string | null; focus: string } | null {
  const next = nextOpen(order, openId, removed);
  if (next === undefined) return null;
  return { open: sideBySide ? next : null, focus: next ?? "title" };
}

/**
 * The focus target after the open conversation closes (TASK-051): its row, or the sub-row of the open message
 * (`msg:<thread>:<message>`; the list falls back to the thread's row when that sub-row is not shown).
 */
export const closeFocus = (threadId: string, messageId?: string | undefined) => (messageId ? `msg:${threadId}:${messageId}` : threadId);
