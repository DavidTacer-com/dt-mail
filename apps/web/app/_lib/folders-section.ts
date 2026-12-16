"use client";
import { create } from "zustand";

/**
 * Whether "Moje mape" in the sidebar is collapsed (TASK-069), per user on this device: localStorage
 * `dt.foldersCollapsed.<userId>` = "1" when collapsed. Expanded by default. Every access is in try/catch: private mode or
 * blocked storage only forgets the choice. The desktop sidebar and the phone drawer share the state.
 */
export const foldersCollapsedKey = (userId: string) => `dt.foldersCollapsed.${userId}`;

const browserStorage = () => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export function loadFoldersCollapsed(userId: string, storage = browserStorage()): boolean {
  try {
    return storage?.getItem(foldersCollapsedKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function saveFoldersCollapsed(userId: string, collapsed: boolean, storage = browserStorage()): void {
  try {
    if (collapsed) storage?.setItem(foldersCollapsedKey(userId), "1");
    else storage?.removeItem(foldersCollapsedKey(userId));
  } catch {
    // storage full or blocked: the choice holds for this page only
  }
}

interface FoldersSectionState {
  userId: string | null;
  collapsed: boolean;
  /** Reads the stored state once per user. */
  load(userId: string): void;
  toggle(): void;
}

export const useFoldersSection = create<FoldersSectionState>((set, get) => ({
  userId: null,
  collapsed: false,
  load(userId) {
    if (get().userId !== userId) set({ userId, collapsed: loadFoldersCollapsed(userId) });
  },
  toggle() {
    const { userId, collapsed } = get();
    if (userId) saveFoldersCollapsed(userId, !collapsed);
    set({ collapsed: !collapsed });
  },
}));
