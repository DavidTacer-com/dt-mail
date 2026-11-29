"use client";
import { create } from "zustand";
import type { ThreadSummary } from "./api";

/**
 * The Unread view keeps what you read in it (ADR-041, Gmail): a thread marked read while the view is open (opening it,
 * or the row's "mark read") leaves the server's `unread=true` answer at the next refetch, but stays listed, as read,
 * until the user leaves the view, so it never vanishes under the cursor. A move out of the Inbox (archive, delete,
 * spam) removes it at once. The list clears the store when it unmounts (another view, another mailbox scope).
 */
interface KeptState {
  rows: Map<string, ThreadSummary>;
  /** Keep these threads (the summaries as they are now, read). */
  keep(threads: ThreadSummary[]): void;
  /** Update the kept ones among these (an action's optimistic effect or the server's answer). */
  update(threads: ThreadSummary[]): void;
  /** Stop keeping (they left the Inbox). */
  drop(ids: string[]): void;
  clear(): void;
}

export const useKept = create<KeptState>((set) => ({
  rows: new Map(),
  keep: (threads) =>
    set((s) => {
      if (!threads.length) return s;
      const rows = new Map(s.rows);
      for (const th of threads) rows.set(th.id, th);
      return { rows };
    }),
  update: (threads) =>
    set((s) => {
      if (!threads.some((th) => s.rows.has(th.id))) return s;
      const rows = new Map(s.rows);
      for (const th of threads) if (rows.has(th.id)) rows.set(th.id, th);
      return { rows };
    }),
  drop: (ids) =>
    set((s) => {
      if (!ids.some((id) => s.rows.has(id))) return s;
      const rows = new Map(s.rows);
      for (const id of ids) rows.delete(id);
      return { rows };
    }),
  clear: () => set((s) => (s.rows.size ? { rows: new Map() } : s)),
}));

/** List order: `lastMessageAt` desc, then `id` desc (the api's keyset order). */
function before(a: ThreadSummary, b: ThreadSummary): number {
  return a.lastMessageAt < b.lastMessageAt ? 1 : a.lastMessageAt > b.lastMessageAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The server's rows plus the kept ones it no longer returns, each in its place by list order. While more pages exist,
 * only kept rows that sort before the last loaded row are shown (the others belong to pages not loaded yet).
 */
export function withKept(items: ThreadSummary[], kept: Map<string, ThreadSummary>, complete: boolean): ThreadSummary[] {
  if (!kept.size) return items;
  const present = new Set(items.map((th) => th.id));
  const last = items.at(-1);
  const extra = [...kept.values()].filter((th) => !present.has(th.id) && (complete || !last || before(th, last) <= 0));
  if (!extra.length) return items;
  return [...items, ...extra].sort(before);
}
