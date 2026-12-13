"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { ApiError, countView, type ThreadSummary, type View, type ViewCount } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";
import { useKept } from "./unread-view";
import type { ThreadPages } from "./thread-actions";

/**
 * Snooze (TASK-059, ADR-078). The presets are Gmail's, in the browser's time zone (the user's): later today 18:00 (only
 * before 17:00, so it is at least an hour away), tomorrow 08:00, this weekend Saturday 08:00 (on weekdays), next week
 * Monday 08:00. The api gets an absolute instant, so the server never needs the zone.
 */
export type SnoozePreset = "laterToday" | "tomorrow" | "weekend" | "nextWeek";

const at = (base: Date, addDays: number, hour: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + addDays, hour, 0, 0, 0);

export function snoozePresets(now: Date): { preset: SnoozePreset; at: Date }[] {
  const out: { preset: SnoozePreset; at: Date }[] = [];
  if (now.getHours() < 17) out.push({ preset: "laterToday", at: at(now, 0, 18) });
  out.push({ preset: "tomorrow", at: at(now, 1, 8) });
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  if (day >= 1 && day <= 5) out.push({ preset: "weekend", at: at(now, 6 - day, 8) });
  out.push({ preset: "nextWeek", at: at(now, ((8 - day) % 7) || 7, 8) });
  return out;
}

/** "sob., 13. dec., 08:00" / "Sat, Dec 13, 08:00": the wake time as the menu, the toast and the Snoozed list show it. */
export function snoozeTime(date: Date | string, locale: string, now = Date.now()): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", ...year, hour: "2-digit", minute: "2-digit" }).format(d);
}

/** `datetime-local` value (local time, minutes) of a date: the custom picker's minimum and default. */
export function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The picker, mounted once in the shell (SnoozeDialog) and opened with `ask`; `onPick` gets the chosen wake time. */
export const useSnoozePicker = create<{ open: { onPick: (until: Date) => void } | null; ask(onPick: (until: Date) => void): void; close(): void }>((set) => ({
  open: null,
  ask: (onPick) => set({ open: { onPick } }),
  close: () => set({ open: null }),
}));

/** Where snooze is offered: where the conversation is in the Inbox (the server copy stays there, ADR-078). */
export const canSnooze = (view: View) => view === "inbox" || view === "unread";

/** Whether a thread listed in `view` stays there after a snooze (`until`) or an unsnooze (null). */
export function staysAfterSnooze(view: View, until: Date | string | null): boolean {
  if (view === "inbox" || view === "unread") return until === null;
  if (view === "snoozed") return until !== null;
  return true;
}

/**
 * Snooze or unsnooze threads of a view: the rows leave the Inbox (or Snoozed) at once, the toast says until when and
 * offers undo by the server's token; counts and lists are refetched. A failure brings the rows back with the refetch.
 */
export function useSnooze(view: View) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t, locale } = useT();
  const toast = useToast();
  const key = ["threads", view];
  const refetch = () => {
    for (const k of ["views", "folders", "threads", "thread"]) void queryClient.invalidateQueries({ queryKey: [k] });
  };
  const mutation = useMutation({
    mutationFn: ({ ids, until }: { ids: string[]; until: string | null }) => api.snoozeThreads(ids, until),
    onMutate: async ({ ids, until }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const set = new Set(ids);
      const stays = staysAfterSnooze(view, until);
      let unread = 0;
      queryClient.setQueriesData<ThreadPages>({ queryKey: key }, (data) =>
        data && {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            items: stays
              ? p.items.map((th) => (set.has(th.id) ? { ...th, snoozedUntil: until } : th))
              : p.items.filter((th) => {
                  if (set.has(th.id) && th.unreadCount > 0) unread++;
                  return !set.has(th.id);
                }),
          })),
        },
      );
      if (view === "unread" && !stays) useKept.getState().drop(ids);
      // The Inbox's count leaves out snoozed mail (the api's rule); the refetch settles the exact number.
      if (unread && (view === "inbox" || view === "unread"))
        queryClient.setQueryData<ViewCount[]>(["views"], (counts) => counts?.map((c) => (c.view === countView(view) ? { ...c, unreadCount: Math.max(0, c.unreadCount - unread) } : c)));
    },
    onError: (error) => {
      const past = error instanceof ApiError && error.details.some((d) => d.field === "until");
      toast.show({ message: t(past ? "snooze.inPast" : error instanceof ApiError && error.status === 404 ? "toast.error.gone" : "toast.failed"), error: true });
    },
    onSuccess: (result, { until }) => {
      const token = result.undo?.token;
      const message = until ? t("done.snooze", { time: snoozeTime(until, locale) }) : t("done.unsnooze");
      toast.show({ message, ...(token ? { undo: () => void restore(token) } : {}) });
    },
    onSettled: refetch,
  });

  async function restore(token: string) {
    try {
      await api.restoreThreads(token);
      toast.show({ message: t("toast.undone") });
    } catch (error) {
      toast.show({ message: t(error instanceof ApiError && error.status === 404 ? "toast.undoExpired" : "toast.failed"), error: true });
    } finally {
      refetch();
    }
  }

  /** `until` null: unsnooze. */
  return (ids: string[], until: Date | null) => {
    if (ids.length) mutation.mutate({ ids, until: until ? until.toISOString() : null });
  };
}

/** The summaries' wake times are ISO strings; a row shows "Odloženo do …" in Snoozed. */
export const snoozedLabel = (th: Pick<ThreadSummary, "snoozedUntil">, t: (k: "snooze.until", p: { time: string }) => string, locale: string) =>
  th.snoozedUntil ? t("snooze.until", { time: snoozeTime(th.snoozedUntil, locale) }) : null;
