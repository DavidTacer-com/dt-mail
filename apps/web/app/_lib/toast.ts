"use client";
import { create } from "zustand";

export interface Toast {
  id: number;
  message: string;
  /** Shown as "Razveljavi" (shortcut z); the toast closes when it runs. */
  undo?: () => void;
  /** Accessible name of the undo button when "Razveljavi" alone is not enough ("Razveljavi pošiljanje"). */
  undoLabel?: string;
  /** Another action (e.g. "Odpri osnutek"); the toast closes when it runs. No shortcut. */
  action?: { label: string; run: () => void };
  /**
   * A fixed deadline (epoch ms): the toast shows the seconds left and closes then; hover or focus do not extend it
   * (the undo window of a send ends on the server, not here; ADR-032). Say the duration in `hint`.
   */
  until?: number;
  /** Stays until replaced or closed (a send in progress, a failed send). */
  sticky?: boolean;
  /** A failure: shown with a warning mark and a bold lead (`title`), announced assertively (role="alert"). */
  error?: boolean;
  /** Read out with the message but not shown (e.g. how long the undo stays available). */
  hint?: string;
  /** Bold first sentence before `message` (the outcome, e.g. "Sporočilo ni bilo poslano."). */
  title?: string;
}

type NewToast = Omit<Toast, "id">;

/**
 * Whether `next` must wait instead of replacing `current`: a running undo countdown is only replaced by another
 * countdown (its undo must stay reachable), and a failure that stays (sticky error) only by another failure or a
 * countdown. Waiting toasts follow when the current one ends.
 */
export function waits(current: Toast | null, next: NewToast, now = Date.now()): boolean {
  if (!current) return false;
  if (current.until !== undefined && current.until > now && next.until === undefined) return true;
  return !!current.error && !!current.sticky && !next.error && next.until === undefined;
}

interface ToastState {
  toast: Toast | null;
  /** Toasts waiting for the current one to end (see `waits`), oldest first. */
  queue: Toast[];
  /** Returns the new toast's id (so a later step can replace or dismiss only that one). */
  show(toast: NewToast): number;
  dismiss(id?: number): void;
}

let next = 1;
/** One toast at a time; a newer one replaces the older unless it must wait (`waits`). */
export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  queue: [],
  show(toast) {
    const id = next++;
    const item = { ...toast, id };
    const { toast: current, queue } = get();
    if (waits(current, toast)) set({ queue: [...queue, item] });
    // A failure that a new countdown displaces is shown again once the countdown ends.
    else if (current?.error && current.sticky) set({ toast: item, queue: [current, ...queue] });
    else set({ toast: item });
    return id;
  },
  dismiss(id) {
    const { toast, queue } = get();
    if (id !== undefined && toast?.id !== id) {
      set({ queue: queue.filter((t) => t.id !== id) });
      return;
    }
    const [first, ...rest] = queue;
    set({ toast: first ?? null, queue: rest });
  },
}));
