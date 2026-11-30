"use client";
import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import type { ThreadDetail, ThreadSummary } from "./api";

/**
 * The Unread view is sticky (ADR-041, TASK-034b, Gmail): every thread that was listed in it and became read stays,
 * in its place, styled as read, until the list is settled: the user leaves the view, reloads, presses "Osveži", or
 * comes back to a tab hidden for more than `SETTLE_AFTER_HIDDEN_MS`. The server's `unread=true` answer is never the
 * only source of rows: this client state is merged into it (`withKept`). A move out of the Inbox removes a row at once.
 *
 * State, all per view session (the list clears it when it unmounts: another view, scope or search):
 * - `listed`: the unread rows the server last listed (their last known data);
 * - `rows` (sticky): rows that left the server's answer while the Inbox still holds them: read here or elsewhere.
 */
interface KeptState {
  rows: Map<string, ThreadSummary>;
  listed: Map<string, ThreadSummary>;
  /** Keep these threads (the summaries as they are now, read). */
  keep(threads: ThreadSummary[]): void;
  /** Update the kept ones among these (an action's optimistic effect or the server's answer). */
  update(threads: ThreadSummary[]): void;
  /** Stop keeping (they left the Inbox, or the user marked them unread: the server lists them again). */
  drop(ids: string[]): void;
  /** The server's rows for this view: remembered while unread; a sticky row the server lists again is no longer sticky. */
  observe(items: ThreadSummary[]): void;
  /** Rows the server stopped listing become sticky (shown, read) until `drop`ped by a verdict. */
  stick(rows: ThreadSummary[]): void;
  /** Settled: nothing sticky any more (the next server answer is the list). */
  settle(): void;
  clear(): void;
}

export const useKept = create<KeptState>((set) => ({
  rows: new Map(),
  listed: new Map(),
  keep: (threads) =>
    set((s) => {
      if (!threads.length) return s;
      const rows = new Map(s.rows);
      const listed = new Map(s.listed);
      for (const th of threads) {
        rows.set(th.id, th);
        listed.delete(th.id);
      }
      return { rows, listed };
    }),
  update: (threads) =>
    set((s) => {
      if (!threads.some((th) => s.rows.has(th.id) || s.listed.has(th.id))) return s;
      const rows = new Map(s.rows);
      const listed = new Map(s.listed);
      for (const th of threads) {
        if (rows.has(th.id)) rows.set(th.id, th);
        if (listed.has(th.id)) listed.set(th.id, th);
      }
      return { rows, listed };
    }),
  drop: (ids) =>
    set((s) => {
      if (!ids.some((id) => s.rows.has(id) || s.listed.has(id))) return s;
      const rows = new Map(s.rows);
      const listed = new Map(s.listed);
      for (const id of ids) {
        rows.delete(id);
        listed.delete(id);
      }
      return { rows, listed };
    }),
  observe: (items) =>
    set((s) => {
      const listed = new Map(s.listed);
      const rows = new Map(s.rows);
      let changed = false;
      for (const th of items) {
        // Unread rows are what the server lists; a read row in the cache is an optimistic one (already sticky).
        if (th.unreadCount > 0) {
          if (listed.get(th.id) !== th) {
            listed.set(th.id, th);
            changed = true;
          }
          if (rows.delete(th.id)) changed = true;
        }
      }
      return changed ? { listed, rows } : s;
    }),
  stick: (gone) =>
    set((s) => {
      if (!gone.length) return s;
      const rows = new Map(s.rows);
      const listed = new Map(s.listed);
      for (const th of gone) {
        rows.set(th.id, th);
        listed.delete(th.id);
      }
      return { rows, listed };
    }),
  settle: () => set((s) => (s.rows.size ? { rows: new Map() } : s)),
  clear: () => set((s) => (s.rows.size || s.listed.size ? { rows: new Map(), listed: new Map() } : s)),
}));

/** List order: `lastMessageAt` desc, then `id` desc (the api's keyset order). */
function before(a: ThreadSummary, b: ThreadSummary): number {
  return a.lastMessageAt < b.lastMessageAt ? 1 : a.lastMessageAt > b.lastMessageAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The server's rows plus the kept ones it no longer returns, each in its place by list order. While more pages exist,
 * only kept rows that sort before the last loaded row are shown (the others belong to pages not loaded yet), so a page
 * loaded later neither repeats nor loses a row. A kept row is read: the server's own row for the id wins when listed.
 */
export function withKept(items: ThreadSummary[], kept: Map<string, ThreadSummary>, complete: boolean): ThreadSummary[] {
  if (!kept.size) return items;
  const present = new Set(items.map((th) => th.id));
  const last = items.at(-1);
  const extra = [...kept.values()].filter((th) => !present.has(th.id) && (complete || !last || before(th, last) <= 0));
  if (!extra.length) return items;
  return [...items, ...extra].sort(before);
}

/**
 * The listed rows the server's answer no longer holds, within what it covers (a row below the last loaded one of an
 * incomplete list may simply be on a page not loaded). They are read, moved out of the Inbox or deleted: `verdict` tells.
 */
export function vanished(listed: Map<string, ThreadSummary>, items: ThreadSummary[], complete: boolean): ThreadSummary[] {
  const present = new Set(items.map((th) => th.id));
  const last = items.at(-1);
  return [...listed.values()].filter((th) => !present.has(th.id) && (complete || !last || before(th, last) <= 0));
}

/**
 * What a vanished row is: `read` (stays, as read), `unread` (still unread, so only beyond the loaded pages: not
 * shown) or `gone` (deleted, or no longer in every folder it was listed in: moved out of the Inbox). The detail is
 * null when the thread does not exist any more. A new message in another folder (a reply in Sent) keeps the row.
 */
export function verdict(row: ThreadSummary, detail: Pick<ThreadDetail, "folderIds" | "messages"> | null): "read" | "unread" | "gone" {
  if (!detail) return "gone";
  const now = new Set(detail.folderIds);
  if (!row.folderIds.every((id) => now.has(id))) return "gone";
  return detail.messages.some((m) => !m.seen && !m.draft) ? "unread" : "read";
}

/** The row as the view shows it once read. */
export const asRead = (th: ThreadSummary): ThreadSummary => (th.unreadCount === 0 ? th : { ...th, unreadCount: 0 });

/** A tab hidden longer than this settles the list when it comes back (the user has been away; Gmail refreshes too). */
export const SETTLE_AFTER_HIDDEN_MS = 10 * 60_000;

/** Settled: read rows go, the server's unread list is shown (an explicit "Osveži", a long-hidden tab). */
export function settleUnread(queryClient: QueryClient): void {
  useKept.getState().settle();
  void queryClient.invalidateQueries({ queryKey: ["threads", "unread"] });
}

/**
 * Looks at the rows the server just stopped listing: those still held by the Inbox and read become sticky at once
 * (no flicker), the others are removed once `check` (the thread's detail) says so. Also re-checks the sticky rows, so a
 * row archived or deleted elsewhere goes at once. `check` resolves null for a thread that does not exist.
 */
export async function reconcile(items: ThreadSummary[], complete: boolean, check: (id: string) => Promise<Pick<ThreadDetail, "folderIds" | "messages"> | null>): Promise<void> {
  const s = useKept.getState();
  s.observe(items);
  const gone = vanished(useKept.getState().listed, items, complete);
  s.stick(gone.map(asRead));
  const inList = new Set(items.map((th) => th.id));
  // Rows in the list as optimistic read rows are checked too: they are sticky, not unread.
  const toCheck = [...useKept.getState().rows.values()].filter((th) => !inList.has(th.id) || th.unreadCount === 0).slice(0, 25);
  await Promise.all(
    toCheck.map(async (row) => {
      try {
        if (verdict(row, await check(row.id)) !== "read") useKept.getState().drop([row.id]);
      } catch {
        // not known (offline): keep what is shown
      }
    }),
  );
}
