"use client";
import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { Mailbox, ViewCount } from "./api";
import { useApi } from "./api-context";
import { mailboxesInDomain, mailboxViewCounts, markerIndexes, shortLabels, sumViewCounts } from "./mailboxes";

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

/**
 * The counts of a list scope (TASK-035-2): one mailbox's (from its folders), a domain group's (its mailboxes' folders
 * summed) or All inboxes' (`GET /views`). undefined until known. `ids`: the scope's mailboxes (empty for All inboxes).
 */
export function useScopeCounts(scope: { mailboxId?: string | undefined; domain?: string | undefined }, ids: string[]): ViewCount[] | undefined {
  const api = useApi();
  const all = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts(), enabled: !scope.mailboxId && !scope.domain });
  const per = useMailboxCounts(scope.mailboxId || scope.domain ? ids : []);
  if (!scope.mailboxId && !scope.domain) return all.data;
  if (!ids.length || ids.some((id) => !per.has(id))) return undefined;
  return sumViewCounts(ids.map((id) => per.get(id)!));
}

/** The mailboxes a list scope covers: the one asked for, a domain group's, or none (All inboxes). */
export function useScopeMailboxes(scope: { mailboxId?: string | undefined; domain?: string | undefined }): MailboxInfo[] {
  const { list, byId } = useMailboxes();
  return useMemo(() => {
    if (scope.mailboxId) return byId.has(scope.mailboxId) ? [byId.get(scope.mailboxId)!] : [];
    return scope.domain ? mailboxesInDomain(list, scope.domain) : [];
  }, [scope.mailboxId, scope.domain, list, byId]);
}
