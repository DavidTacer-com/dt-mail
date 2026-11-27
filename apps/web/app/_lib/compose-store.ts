"use client";
import { create } from "zustand";
import type { ComposeInit } from "./compose";

/** One open composer: a new message (`init`) or an existing draft (`draftId`). */
export interface ComposeWindow {
  key: string;
  draftId?: string;
  init?: ComposeInit;
  minimized: boolean;
}

/** Docked windows side by side, like the Gmail model (PRODUCT-SPEC: several drafts open at once). */
export const MAX_WINDOWS = 3;

interface ComposeState {
  windows: ComposeWindow[];
  open(w: { draftId?: string; init?: ComposeInit }): void;
  close(key: string): void;
  setMinimized(key: string, minimized: boolean): void;
  /** A new window's draft got its id from the api: reopening that draft focuses this window. */
  setDraftId(key: string, draftId: string): void;
}

let seq = 0;

export const useCompose = create<ComposeState>((set) => ({
  windows: [],
  open({ draftId, init }) {
    set(({ windows }) => {
      const existing = draftId ? windows.find((w) => w.draftId === draftId) : undefined;
      if (existing) return { windows: windows.map((w) => (w === existing ? { ...w, minimized: false } : w)) };
      const next: ComposeWindow = { key: `c${++seq}`, minimized: false, ...(draftId ? { draftId } : {}), ...(init ? { init } : {}) };
      // Beyond the limit the oldest window gives way; it saved as you typed, so nothing is lost (it stays in Drafts).
      const kept = windows.length >= MAX_WINDOWS ? windows.slice(windows.length - MAX_WINDOWS + 1) : windows;
      return { windows: [...kept, next] };
    });
  },
  close(key) {
    set(({ windows }) => ({ windows: windows.filter((w) => w.key !== key) }));
  },
  setMinimized(key, minimized) {
    set(({ windows }) => ({ windows: windows.map((w) => (w.key === key ? { ...w, minimized } : w)) }));
  },
  setDraftId(key, draftId) {
    set(({ windows }) => ({ windows: windows.map((w) => (w.key === key ? { ...w, draftId } : w)) }));
  },
}));
