"use client";
import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { Mailbox, ViewCount } from "./api";
import { useApi } from "./api-context";
import { mailboxViewCounts, markerIndexes, shortLabels } from "./mailboxes";

export interface MailboxInfo extends Mailbox {
  /** `--dt-marker-<n>` */
  marker: number;
  /** Visible short name in list rows (the full address is the accessible name). */
  label: string;
}

/** The user's mailboxes with their marker colour and short label (`["mailboxes"]`, shared with the sidebar). */
export function useMailboxes() {
  const api = useApi();
  // While a mailbox runs its first sync (or resumes), poll for its state: there is no live push yet (TASK-017).
  const query = useQuery({
    queryKey: ["mailboxes"],
    queryFn: () => api.mailboxes(),
    refetchInterval: (q) => (q.state.data?.some((m) => m.syncState === "syncing") ? 5_000 : false),
  });
  const list = useMemo<MailboxInfo[]>(() => {
    const data = query.data ?? [];
    const markers = markerIndexes(data);
    const labels = shortLabels(data);
    return data.map((m) => ({ ...m, marker: markers.get(m.id) ?? 0, label: labels.get(m.id) ?? m.address }));
  }, [query.data]);
  const byId = useMemo(() => new Map(list.map((m) => [m.id, m])), [list]);
  return { query, list, byId };
}

/** Per-mailbox view counts from `GET /folders?mailboxId` (`["folders", id]`), one request per mailbox. */
export function useMailboxCounts(ids: string[]): Map<string, ViewCount[]> {
  const api = useApi();
  const results = useQueries({
    queries: ids.map((id) => ({ queryKey: ["folders", id], queryFn: () => api.folders(id), select: mailboxViewCounts })),
  });
  return new Map(ids.flatMap((id, i) => (results[i]?.data ? [[id, results[i].data] as const] : [])));
}
