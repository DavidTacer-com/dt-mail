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
   * A fixed deadline (epoch ms): the toast shows the seconds left and closes then, hover or focus do not extend it
   * (the undo window of a send ends on the server, not here).
   */
  until?: number;
  /** Stays until replaced or closed (a send in progress). */
  sticky?: boolean;
  error?: boolean;
}

interface ToastState {
  toast: Toast | null;
  /** Returns the new toast's id (so a later step can replace or dismiss only that one). */
  show(toast: Omit<Toast, "id">): number;
  dismiss(id?: number): void;
}

let next = 1;
/** One toast at a time (a newer one replaces the older). The Toaster times it out and pauses on hover and focus. */
export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  show(toast) {
    const id = next++;
    set({ toast: { ...toast, id } });
    return id;
  },
  dismiss(id) {
    if (id === undefined || get().toast?.id === id) set({ toast: null });
  },
}));
