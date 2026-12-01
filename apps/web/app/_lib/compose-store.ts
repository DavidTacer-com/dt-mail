"use client";
import { create } from "zustand";
import type { ComposeInit } from "./compose";

/** One open composer: a new message (`init`) or an existing draft (`draftId`). */
export interface ComposeWindow {
  key: string;
  draftId?: string;
  init?: ComposeInit;
  minimized: boolean;
  /** Set by the window while it has changes the api has not stored (it must not be closed for space). */
  unsaved?: boolean;
  /** Focused when the window opened (its button): focus returns there when it closes. */
  opener?: HTMLElement | null;
  /** A draft the api made just now for this window (a forward): its starting signature may still be swapped (TASK-041). */
  fresh?: boolean;
}

/** Docked windows side by side, like the Gmail model (PRODUCT-SPEC: several drafts open at once). */
export const MAX_WINDOWS = 3;

interface ComposeState {
  windows: ComposeWindow[];
  /** The window shown large and centred (desktop), if any. */
  expanded: string | null;
  /** false: all windows have unsaved changes, nothing was opened (the caller says so). */
  open(w: { draftId?: string; init?: ComposeInit; opener?: HTMLElement | null; fresh?: boolean }): boolean;
  close(key: string): void;
  setMinimized(key: string, minimized: boolean): void;
  setExpanded(key: string | null): void;
  setUnsaved(key: string, unsaved: boolean): void;
  /** A new window's draft got its id from the api: reopening that draft focuses this window. */
  setDraftId(key: string, draftId: string): void;
}

let seq = 0;

export const useCompose = create<ComposeState>((set, get) => ({
  windows: [],
  expanded: null,
  open({ draftId, init, opener, fresh }) {
    const { windows } = get();
    const existing = draftId ? windows.find((w) => w.draftId === draftId) : undefined;
    if (existing) {
      // Already open: bring it to the front (newest place, shown on a phone), open and focused by the window.
      set({ windows: [...windows.filter((w) => w !== existing), { ...existing, minimized: false }] });
      return true;
    }
    let kept = windows;
    if (windows.length >= MAX_WINDOWS) {
      // The oldest window without unsaved changes gives way (its draft is stored); one that cannot save never does.
      const victim = windows.find((w) => !w.unsaved);
      if (!victim) return false;
      kept = windows.filter((w) => w !== victim);
    }
    const next: ComposeWindow = { key: `c${++seq}`, minimized: false, opener: opener ?? null, ...(draftId ? { draftId } : {}), ...(init ? { init } : {}), ...(fresh ? { fresh } : {}) };
    set({ windows: [...kept, next] });
    return true;
  },
  close(key) {
    set(({ windows, expanded }) => ({ windows: windows.filter((w) => w.key !== key), expanded: expanded === key ? null : expanded }));
  },
  setMinimized(key, minimized) {
    set(({ windows, expanded }) => ({ windows: windows.map((w) => (w.key === key ? { ...w, minimized } : w)), expanded: minimized && expanded === key ? null : expanded }));
  },
  setExpanded(expanded) {
    set({ expanded });
  },
  setUnsaved(key, unsaved) {
    set(({ windows }) => ({ windows: windows.map((w) => (w.key === key && !!w.unsaved !== unsaved ? { ...w, unsaved } : w)) }));
  },
  setDraftId(key, draftId) {
    set(({ windows }) => ({ windows: windows.map((w) => (w.key === key ? { ...w, draftId } : w)) }));
  },
}));
