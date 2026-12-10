"use client";
import { useSyncExternalStore } from "react";

// What opening a conversation marks read (TASK-058, ADR-077). Only the unread messages the reader was shown when it opened:
// mail that arrives while the conversation stays open (a reading pane left open, a background tab, the PWA) stays unread.
// Nothing is marked while the page is hidden, and a conversation the app opened by itself (the next one after an action
// took the open one out of the list) is marked only once the reader does something in it.

interface Seen {
  id: string;
  seen: boolean;
}

/**
 * The unread messages shown when the conversation opens: the one message asked for (a sub-row of the list, TASK-051),
 * or every unread message of the conversation (also when the message asked for is no longer in it: the whole
 * conversation is shown then).
 */
export function unreadShown(messages: readonly Seen[], messageId?: string): string[] {
  const only = messageId ? messages.find((m) => m.id === messageId) : undefined;
  if (only) return only.seen ? [] : [only.id];
  return messages.filter((m) => !m.seen).map((m) => m.id);
}

/**
 * Whether the open conversation may be marked read now: its messages are there, the page is visible, and the reader
 * chose it (opened it) or, when the app opened it by itself, has done something in it since.
 */
export function mayMarkRead(s: { loaded: boolean; visible: boolean; autoOpened: boolean; engaged: boolean }): boolean {
  return s.loaded && s.visible && (!s.autoOpened || s.engaged);
}

const subscribe = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};

/** Whether the page is visible (not a background tab, a minimised window or a PWA in the background). */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribe, () => document.visibilityState === "visible", () => false);
}
