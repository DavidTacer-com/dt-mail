"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi } from "./api-context";
import { invalidationKeys, LiveSync } from "./live-sync";

/**
 * Keeps the signed-in shell's queries current with the change stream (TASK-017). While a mutation is in flight its
 * optimistic state is not overwritten by a refetch: invalidations wait until no mutation runs (each mutation also
 * invalidates when it settles).
 */
export function useLiveSync(): void {
  const api = useApi();
  const queryClient = useQueryClient();
  // Only once signed in (a stream without a session answers 401), and anew for another user.
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const userId = me.data?.userId;
  useEffect(() => {
    if (!userId) return;
    const pending = new Map<string, string[]>();
    let unsubscribe: (() => void) | undefined;
    const flush = () => {
      for (const key of pending.values()) void queryClient.invalidateQueries({ queryKey: key });
      pending.clear();
    };
    const live = new LiveSync({
      open: () => api.liveEvents(),
      sync: (cursor) => api.sync(cursor),
      apply: (changes) => {
        for (const key of invalidationKeys(changes)) pending.set(key.join("\u0000"), key);
        if (queryClient.isMutating() === 0) return flush();
        unsubscribe ??= queryClient.getMutationCache().subscribe(() => {
          if (queryClient.isMutating() !== 0) return;
          unsubscribe?.();
          unsubscribe = undefined;
          flush();
        });
      },
    });
    live.start();
    return () => {
      live.stop();
      unsubscribe?.();
    };
  }, [api, queryClient, userId]);
}
