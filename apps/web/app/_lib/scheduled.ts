"use client";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ScheduledSend } from "./api";
import { useApi } from "./api-context";

/**
 * Načrtovano (TASK-065): the scheduled sends, refetched on every `draft` change (live sync) and, while one is due within
 * the next minutes, every 30 s, so "Pošiljanje …" and the outcome show without a change record in between.
 */
export function useScheduledSends() {
  const api = useApi();
  return useQuery({
    queryKey: ["scheduled"],
    queryFn: () => api.scheduledSends(),
    refetchInterval: (q) => ((q.state.data ?? []).some((s) => s.state === "sending" || (s.state === "scheduled" && Date.parse(s.sendAt) - Date.now() < 5 * 60_000)) ? 30_000 : false),
  });
}

/** Rows that were waiting in an earlier answer and are failed in this one: this session saw them fail. */
export function newlyFailed(before: readonly ScheduledSend[] | undefined, now: readonly ScheduledSend[]): ScheduledSend[] {
  if (!before) return [];
  const waiting = new Set(before.filter((s) => s.state !== "failed").map((s) => s.id));
  return now.filter((s) => s.state === "failed" && waiting.has(s.id));
}

/** Calls `onFail` for each scheduled send this tab saw fail (the shell shows it like any failed send). */
export function useScheduledFailures(onFail: (s: ScheduledSend) => void) {
  const { data } = useScheduledSends();
  const prev = useRef<ScheduledSend[] | undefined>(undefined);
  const cb = useRef(onFail);
  cb.current = onFail;
  useEffect(() => {
    if (!data) return;
    for (const s of newlyFailed(prev.current, data)) cb.current(s);
    prev.current = data;
  }, [data]);
}
