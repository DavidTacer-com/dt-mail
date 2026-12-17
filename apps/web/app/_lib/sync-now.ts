"use client";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { MailApi, Mailbox, SyncNow } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";

// "Preveri novo pošto" (TASK-071, ADR-086): the sidebar's refresh button and the list's "Osveži" ask the api, which
// asks the worker to check the mailboxes on the IMAP server now. The button spins until every asked mailbox reports a
// sync at or after the request (GET /mailboxes `lastSyncedAt`), so "Sinhronizirano pred …" then says "zdaj". New mail
// arrives as always: change records and the event stream (ADR-042).

/** How long the button waits for the worker before it gives up (the server may be slow or unreachable). */
export const SYNC_NOW_TIMEOUT_MS = 30_000;
/** GET /mailboxes while waiting. */
export const SYNC_NOW_POLL_MS = 1_000;
/** A check that answers at once still spins this long, so the click is seen to have done something. */
export const SYNC_NOW_MIN_SPIN_MS = 600;

/**
 * Has every asked mailbox been checked since `requestedAt`? A mailbox that is gone (removed meanwhile) or now refuses
 * its password (`error`, shown in the switcher as before) no longer holds the button.
 */
export function syncNowDone(asked: Pick<SyncNow, "requestedAt" | "mailboxIds">, list: readonly Pick<Mailbox, "id" | "syncState" | "lastSyncedAt">[]): boolean {
  const at = Date.parse(asked.requestedAt);
  return asked.mailboxIds.every((id) => {
    const m = list.find((x) => x.id === id);
    if (!m || m.syncState === "error") return true;
    return m.lastSyncedAt !== null && Date.parse(m.lastSyncedAt) >= at;
  });
}

export type SyncNowOutcome = "done" | "slow" | "failed";

/**
 * One check: the request, then GET /mailboxes every `pollMs` until `syncNowDone` or the timeout. `failed`: the api
 * refused or could not be reached; `slow`: the worker did not report back in time (nothing is wrong with the mail).
 */
export async function runSyncNow(
  api: Pick<MailApi, "syncNow">,
  fetchMailboxes: () => Promise<Mailbox[]>,
  options: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<SyncNowOutcome> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  let asked: SyncNow;
  try {
    asked = await api.syncNow();
  } catch {
    return "failed";
  }
  const end = now() + (options.timeoutMs ?? SYNC_NOW_TIMEOUT_MS);
  for (;;) {
    try {
      if (syncNowDone(asked, await fetchMailboxes())) return "done";
    } catch {
      // A failed list read is retried until the timeout, as the list itself does.
    }
    if (now() >= end) return "slow";
    await sleep(options.pollMs ?? SYNC_NOW_POLL_MS);
  }
}

const useSyncNowState = create<{ checking: boolean }>(() => ({ checking: false }));

/**
 * The shared check: one at a time across the sidebar, the phone drawer and the list header (a click while one runs does
 * nothing more; the api coalesces anyway). A failure or a timeout shows a toast; the mailbox list is refetched either way.
 */
export function useSyncNow(): { checking: boolean; check: () => void } {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useT();
  const checking = useSyncNowState((s) => s.checking);
  const check = useCallback(() => {
    if (useSyncNowState.getState().checking) return;
    useSyncNowState.setState({ checking: true });
    const started = Date.now();
    const fetchMailboxes = () => queryClient.fetchQuery({ queryKey: ["mailboxes"], queryFn: () => api.mailboxes(), staleTime: 0 });
    void runSyncNow(api, fetchMailboxes)
      .then(async (outcome) => {
        if (outcome !== "done") toast.show({ message: t(outcome === "slow" ? "sync.now.slow" : "sync.now.failed"), error: true });
        const left = SYNC_NOW_MIN_SPIN_MS - (Date.now() - started);
        if (left > 0) await new Promise((r) => setTimeout(r, left));
      })
      .finally(() => {
        useSyncNowState.setState({ checking: false });
        void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      });
  }, [api, queryClient, toast, t]);
  return { checking, check };
}
