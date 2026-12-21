"use client";
import { create } from "zustand";

/**
 * Whether the reply-reminder bar at the top of the Inbox is expanded (TASK-074), per user on this device: localStorage
 * `dt.nudgesExpanded.<userId>` = "1" when expanded. Collapsed by default, so reminders never push new mail down. Every
 * access is in try/catch: private mode or blocked storage only forgets the choice (as `dt.foldersCollapsed`, TASK-069).
 */
export const nudgesExpandedKey = (userId: string) => `dt.nudgesExpanded.${userId}`;

const browserStorage = () => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export function loadNudgesExpanded(userId: string, storage = browserStorage()): boolean {
  try {
    return storage?.getItem(nudgesExpandedKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function saveNudgesExpanded(userId: string, expanded: boolean, storage = browserStorage()): void {
  try {
    if (expanded) storage?.setItem(nudgesExpandedKey(userId), "1");
    else storage?.removeItem(nudgesExpandedKey(userId));
  } catch {
    // storage full or blocked: the choice holds for this page only
  }
}

interface NudgesBarState {
  userId: string | null;
  expanded: boolean;
  /** Reads the stored state once per user. */
  load(userId: string): void;
  toggle(): void;
}

export const useNudgesBar = create<NudgesBarState>((set, get) => ({
  userId: null,
  expanded: false,
  load(userId) {
    if (get().userId !== userId) set({ userId, expanded: loadNudgesExpanded(userId) });
  },
  toggle() {
    const { userId, expanded } = get();
    if (userId) saveNudgesExpanded(userId, !expanded);
    set({ expanded: !expanded });
  },
}));
