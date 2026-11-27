"use client";
import { create } from "zustand";

export interface Toast {
  id: number;
  message: string;
  /** Shown as "Razveljavi" (shortcut z); the toast closes when it runs. */
  undo?: () => void;
  error?: boolean;
}

interface ToastState {
  toast: Toast | null;
  show(toast: Omit<Toast, "id">): void;
  dismiss(id?: number): void;
}

let next = 1;
/** One toast at a time (a newer one replaces the older). The Toaster times it out and pauses on hover and focus. */
export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  show(toast) {
    set({ toast: { ...toast, id: next++ } });
  },
  dismiss(id) {
    if (id === undefined || get().toast?.id === id) set({ toast: null });
  },
}));
