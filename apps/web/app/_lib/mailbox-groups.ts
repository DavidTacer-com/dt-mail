"use client";
import { create } from "zustand";
import { senderKey } from "./colour-pref";

/**
 * Collapsed domain groups of the mailbox switcher (TASK-033-3), per user on this device: localStorage
 * `dt.mailboxGroups.<userId>` holds short hashes of the collapsed domains (never the domains in plain text). Groups are
 * expanded by default. Every access is in try/catch: private mode or blocked storage only forgets the choice.
 */
export const groupsKey = (userId: string) => `dt.mailboxGroups.${userId}`;
export const domainKey = (domain: string) => senderKey(domain);

const browserStorage = () => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export function loadCollapsed(userId: string, storage = browserStorage()): Set<string> {
  try {
    const list: unknown = JSON.parse(storage?.getItem(groupsKey(userId)) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveCollapsed(userId: string, collapsed: Set<string>, storage = browserStorage()): void {
  try {
    storage?.setItem(groupsKey(userId), JSON.stringify([...collapsed]));
  } catch {
    // storage full or blocked: the choice holds for this page only
  }
}

interface GroupsState {
  userId: string | null;
  collapsed: Set<string>;
  /** Reads the stored state once per user (the desktop sidebar and the phone drawer share it). */
  load(userId: string): void;
  toggle(domain: string): void;
}

export const useMailboxGroups = create<GroupsState>((set, get) => ({
  userId: null,
  collapsed: new Set(),
  load(userId) {
    if (get().userId !== userId) set({ userId, collapsed: loadCollapsed(userId) });
  },
  toggle(domain) {
    const { userId, collapsed } = get();
    const next = new Set(collapsed);
    const key = domainKey(domain);
    if (!next.delete(key)) next.add(key);
    if (userId) saveCollapsed(userId, next);
    set({ collapsed: next });
  },
}));
