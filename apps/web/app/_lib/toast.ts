"use client";
import { create } from "zustand";

export interface Toast {
  id: number;
  message: string;
  /** Shown as "Razveljavi"; the toast closes when it runs. */
  undo?: () => void;
  error?: boolean;
}

interface ToastState {
  toast: Toast | null;
  show(toast: Omit<Toast, "id">): void;
  dismiss(id?: number): void;
}

let next = 1;
/** One toast at a time (a newer one replaces the older), like familiar mail clients. */
export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  show(toast) {
    const id = next++;
    set({ toast: { ...toast, id } });
    setTimeout(() => get().dismiss(id), toast.undo ? 8000 : 5000);
  },
  dismiss(id) {
    if (id === undefined || get().toast?.id === id) set({ toast: null });
  },
}));
