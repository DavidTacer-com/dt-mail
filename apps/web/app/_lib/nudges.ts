import type { Nudge, ThreadAction, ThreadSummary } from "./api";
import { applyAction } from "./api";

/**
 * Reply reminders (TASK-064, ADR-082) in the Inbox: the api lists the conversations nobody answered (`GET /nudges`); the
 * list shows them in one collapsible bar on top (TASK-074), each once, with "Sent 3 days ago" and Follow up / Dismiss. The cache key sits under
 * `["threads"]`, so every refetch of the lists (actions, live sync, a draft sent) refetches the reminders too.
 */
export const nudgesKey = (scopeKey: string) => ["threads", "nudges", scopeKey] as const;
export const NUDGES_PREFIX = ["threads", "nudges"] as const;

/** Actions that take a conversation out of the Inbox; the api closes its reminder with them. */
const CLOSES: ReadonlySet<ThreadAction> = new Set<ThreadAction>(["archive", "trash", "spam", "deleteForever"]);

/**
 * The list's rows with the reminders folded in (TASK-074, ADR-088): the reminded conversations are never mixed into the
 * list's own order. Collapsed (default) they are not in the rows at all, only counted by the bar; expanded they sit under
 * the bar, above the list. Each reminded conversation once, as its list row when the list has it (that row follows
 * actions at once), else as the reminder's summary. New mail therefore always starts at the top of the list.
 */
export function withNudges(items: readonly ThreadSummary[], nudges: readonly Nudge[], expanded: boolean): ThreadSummary[] {
  if (!nudges.length) return [...items];
  const byId = new Map(items.map((th) => [th.id, th]));
  const top = nudges.map((n) => byId.get(n.thread.id) ?? n.thread);
  const ids = new Set(top.map((th) => th.id));
  const rest = items.filter((th) => !ids.has(th.id));
  return expanded ? [...top, ...rest] : rest;
}

/** The reminders after `action` on `ids`, as the api will answer (optimistic). */
export function nudgesAfter(nudges: readonly Nudge[], ids: ReadonlySet<string>, action: ThreadAction): Nudge[] {
  if (CLOSES.has(action)) return nudges.filter((n) => !ids.has(n.thread.id));
  return nudges.map((n) => (ids.has(n.thread.id) ? { ...n, thread: applyAction(n.thread, action) } : n));
}

/** Whole days since the user's message, at least 1 ("Sent 3 days ago"). */
export function nudgeDays(sentAt: string, now: Date): number {
  return Math.max(1, Math.floor((now.getTime() - Date.parse(sentAt)) / 86_400_000));
}
