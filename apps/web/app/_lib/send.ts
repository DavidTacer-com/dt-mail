"use client";
import { useCallback } from "react";
import { create } from "zustand";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ApiError, conflictIssue, type ReplyPartstat } from "./api";
import { useApi } from "./api-context";
import { useCompose } from "./compose-store";
import { useT } from "./i18n";
import { scheduleLabel } from "./schedule";
import { useToast } from "./toast";

/** Default undo window (seconds, api range 0–30). A user setting can replace it later. */
export const UNDO_SECONDS = 10;
/**
 * The countdown ends this much before the server's window, measured from when the answer arrived (not from the
 * server's `sendAt`, so a wrong device clock cannot stretch it): an undo pressed at "1" still reaches the api in time.
 */
export const UNDO_MARGIN_MS = 750;
/** After this long without an outcome the "sending" note says it takes longer; polling goes on until GIVE_UP_MS. */
export const SLOW_MS = 20_000;
export const GIVE_UP_MS = 15 * 60_000;
/**
 * A send whose request failed on the way (network, 5xx, a key still `in_progress` after an api restart) is retried with
 * the same Idempotency-Key for this long (TASK-018c, ADR-051): a deploy (~1 min) plus the api's 120 s in-progress lease
 * of a request cut off mid-way. Every retry is safe: a request that did reach the api is replayed, never sent twice.
 */
export const SEND_RETRY_BUDGET_MS = 150_000;

/** Delay before retry `attempt` (1-based): 1, 2, 4, 8 s, then every 15 s. */
export function retryDelay(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

/**
 * Whether a failed request may have failed on the way and is worth repeating with the same key: no answer (network),
 * a 5xx (a proxy's 502/503 during a deploy, an api error), 408, or 409 `idempotency_in_progress` (the same key's
 * earlier request is still running or was cut off; the api claims it again after its lease).
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.status === 0 || error.status === 408 || error.status >= 500) return true;
  return error.status === 409 && error.code === "idempotency_in_progress";
}

/**
 * Runs `call` until it succeeds or fails for good: transient failures (see isTransient) are repeated after
 * retryDelay while the next attempt still starts within `budgetMs`; `onRetry` tells the caller a retry is waiting.
 */
export async function withRetries<T>(call: () => Promise<T>, opts: { budgetMs?: number; onRetry?: (attempt: number) => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const budget = opts.budgetMs ?? SEND_RETRY_BUDGET_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const delay = retryDelay(attempt);
      if (!isTransient(error) || Date.now() - started + delay > budget) throw error;
      opts.onRetry?.(attempt);
      await sleep(delay);
    }
  }
}

/** A send this tab scheduled: tracked until the api reports sent, failed or cancelled. */
export interface TrackedSend {
  outboxId: string;
  draftId: string;
  /** Local epoch ms when the countdown ends (see UNDO_MARGIN_MS). */
  undoUntil: number;
  startedAt: number;
  /** An invitation answer (TASK-063): its hidden draft is never opened; the card of this message follows its state. */
  invitation?: { messageId: string };
}

interface SendsState {
  sends: TrackedSend[];
  /**
   * Drafts this tab sent (the api accepted the send) and that did not come back: a conversation open on one of them may
   * be gone when the send finishes, which is not an error (TASK-047). Kept after the outcome; `forget` on undo or failure.
   */
  accepted: string[];
  add(s: TrackedSend): void;
  remove(outboxId: string): void;
  forget(draftId: string): void;
}

export const useSends = create<SendsState>((set) => ({
  sends: [],
  accepted: [],
  add(s) {
    set(({ sends, accepted }) => ({ sends: [...sends.filter((x) => x.outboxId !== s.outboxId), s], accepted: s.invitation || accepted.includes(s.draftId) ? accepted : [...accepted, s.draftId] }));
  },
  remove(outboxId) {
    set(({ sends }) => ({ sends: sends.filter((x) => x.outboxId !== outboxId) }));
  },
  forget(draftId) {
    set(({ accepted }) => ({ accepted: accepted.filter((id) => id !== draftId) }));
  },
}));

/** Why a send request was refused, as the composer shows it. */
export type SendError =
  | { kind: "required" | "invalid" | "tooMany" | "rejected" | "save" | "sending" | "sent" | "gone" | "failed" | "attachmentsPending" | "attachmentsFailed" | "attachmentsTooLarge" }
  | { kind: "rateLimited"; retryAfter: number | null };

export function sendErrorOf(error: unknown): SendError {
  if (!(error instanceof ApiError)) return { kind: "failed" };
  if (error.status === 429) return { kind: "rateLimited", retryAfter: error.retryAfter };
  if (error.status === 404) return { kind: "gone" };
  if (error.status === 409) {
    // Only the api's own "frozen by a send" answer means it is sending; another 409 (a key still in progress) does not.
    const issue = error.code === "conflict" ? conflictIssue(error) : null;
    if (issue === "sent" || issue === "sending") return { kind: issue };
    if (error.code === "conflict" && error.details.some((d) => d.field === "attachmentIds" && d.issue === "pending")) return { kind: "attachmentsPending" };
    return { kind: "failed" };
  }
  if (error.status === 400) {
    const to = error.details.find((d) => d.field === "to");
    if (to?.issue === "required") return { kind: "required" };
    if (to?.issue === "too_many") return { kind: "tooMany" };
    const att = error.details.find((d) => d.field === "attachmentIds");
    if (att?.issue === "failed") return { kind: "attachmentsFailed" };
    if (att?.issue === "too_large") return { kind: "attachmentsTooLarge" };
    return { kind: "rejected" };
  }
  return { kind: "failed" };
}

/** Delay before the next outbox poll: quick while a send normally finishes, slower once it takes long (SMTP retries). */
export function pollDelay(elapsedMs: number): number {
  return elapsedMs < SLOW_MS ? 1500 : elapsedMs < 2 * 60_000 ? 5000 : 15_000;
}

/** The message key for a failed send's `errorCode` (worker codes, TASK-019-2). */
export function failureKey(errorCode: string | null) {
  switch (errorCode) {
    case "smtp_rejected":
      return "send.failed.rejected" as const;
    case "smtp_auth":
      return "send.failed.auth" as const;
    case "mailbox_paused":
      return "send.failed.paused" as const;
    case "message_too_large":
      return "send.failed.tooLarge" as const;
    case "smtp_unknown":
      return "send.failed.unknown" as const;
    default:
      return "send.failed.other" as const;
  }
}

/** A wait in whole minutes below two hours, else whole hours (rounded up: never earlier than the api allows). */
export function waitUnit(seconds: number): { unit: "minutes" | "hours"; count: number } {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes < 120 ? { unit: "minutes", count: minutes } : { unit: "hours", count: Math.ceil(minutes / 60) };
}

/** Opens a draft again in a composer (after an undo or a failed send); a stale cached copy is dropped first. */
export function useReopen() {
  const queryClient = useQueryClient();
  const open = useCompose((s) => s.open);
  return useCallback(
    (s: Pick<TrackedSend, "draftId">) => {
      queryClient.removeQueries({ queryKey: ["draft", s.draftId] });
      // Focus returns to the main area when this window closes (the toast that opened it is gone by then).
      return open({ draftId: s.draftId, opener: document.getElementById("main") });
    },
    [open, queryClient],
  );
}

/** Undo of one tracked send from the countdown toast (also by "z"). */
export function useUndoSend() {
  const api = useApi();
  const { t } = useT();
  const queryClient = useQueryClient();
  const show = useToast((s) => s.show);
  const remove = useSends((s) => s.remove);
  const forget = useSends((s) => s.forget);
  const reopen = useReopen();
  const undo = useCallback(
    async (s: TrackedSend): Promise<void> => {
      const pending = show({ message: t("send.undoing"), sticky: true });
      try {
        await api.cancelSend(s.outboxId);
      } catch (error) {
        const issue = conflictIssue(error);
        if (issue === "expired" || issue === "sending") show({ message: t("send.tooLate"), sticky: true });
        else if (issue === "sent" || issue === "failed") useToast.getState().dismiss(pending); // the tracker reports the outcome
        else if (issue === "cancelled") {
          remove(s.outboxId); // undone in another tab: the draft is editable there
          useToast.getState().dismiss(pending);
        }
        else if (Date.now() < s.undoUntil)
          show({ message: t("send.undoFailed"), error: true, undo: () => void undo(s), undoLabel: t("send.undoLabel"), until: s.undoUntil });
        else show({ message: t("send.undoFailed"), error: true });
        return;
      }
      remove(s.outboxId);
      if (s.invitation) {
        // An answer has nothing to edit: the card goes back to the earlier answer (TASK-063).
        void queryClient.invalidateQueries({ queryKey: ["invitation", s.invitation.messageId] });
        show({ message: t("invite.toast.undone") });
        return;
      }
      forget(s.draftId);
      show({ message: reopen(s) ? t("send.undone") : t("send.undoneInDrafts") });
    },
    [api, forget, queryClient, remove, reopen, show, t],
  );
  return undo;
}

/**
 * Sends a saved draft with the undo window: the countdown toast offers "Razveljavi" until shortly before `sendAt`,
 * then SendTracker reports the outcome. Transient failures are retried with the same key (withRetries); a final
 * failure throws the api's error (the composer shows it and stays open). Nothing is shown before the api accepted.
 */
export function useSendDraft() {
  const api = useApi();
  const { t, tn, locale } = useT();
  const show = useToast((s) => s.show);
  const add = useSends((s) => s.add);
  const undo = useUndoSend();
  const cancelScheduled = useCancelScheduled();
  const router = useRouter();
  const queryClient = useQueryClient();
  return useCallback(
    async (draftId: string, opts: { key: string; onRetry?: (attempt: number) => void; budgetMs?: number; at?: Date }) => {
      const retry = { ...(opts.onRetry ? { onRetry: opts.onRetry } : {}), ...(opts.budgetMs !== undefined ? { budgetMs: opts.budgetMs } : {}) };
      if (opts.at) {
        // Scheduled send (TASK-065): nothing to count down; Načrtovano lists it and the worker sends it at its time.
        const at = opts.at.toISOString();
        const scheduled = await withRetries(() => api.sendDraft(draftId, { sendAt: at }, opts.key), retry);
        // Osnutki, its count and the open conversation no longer show the draft.
        for (const key of ["scheduled", "threads", "views", "thread"]) void queryClient.invalidateQueries({ queryKey: [key] });
        show({
          message: t("send.scheduledFor", { time: scheduleLabel(scheduled.sendAt, locale) }),
          undo: () => void cancelScheduled({ id: scheduled.outboxId, draftId }),
          undoLabel: t("send.undoLabel"),
          action: { label: t("send.viewScheduled"), run: () => router.push("/mail/scheduled") },
        });
        return scheduled;
      }
      const result = await withRetries(() => api.sendDraft(draftId, { undoSeconds: UNDO_SECONDS }, opts.key), retry);
      const now = Date.now();
      // Never longer than the window asked for; shorter when the server says less is left (a replayed answer).
      const windowMs = Math.min(UNDO_SECONDS * 1000, result.remainingMs ?? Infinity);
      const tracked: TrackedSend = {
        outboxId: result.outboxId,
        draftId,
        undoUntil: now + Math.max(0, windowMs - UNDO_MARGIN_MS),
        startedAt: now,
      };
      add(tracked);
      if (windowMs - UNDO_MARGIN_MS >= 1000) show({
          message: t("send.scheduled"),
          hint: tn("send.undoHint", Math.floor((tracked.undoUntil - now) / 1000)),
          undo: () => void undo(tracked),
          undoLabel: t("send.undoLabel"),
          until: tracked.undoUntil,
        });
      else show({ message: t("send.sending"), sticky: true });
      return result;
    },
    [add, api, cancelScheduled, locale, queryClient, router, show, t, tn, undo],
  );
}

/**
 * Cancels a scheduled send (TASK-065: the toast after scheduling, Načrtovano): the draft opens again in a composer, or
 * is in Osnutki when no window can open. Too late (its time came): said so. Returns whether it was cancelled.
 */
export function useCancelScheduled() {
  const api = useApi();
  const { t } = useT();
  const show = useToast((s) => s.show);
  const reopen = useReopen();
  const queryClient = useQueryClient();
  return useCallback(
    async (s: { id: string; draftId: string }): Promise<boolean> => {
      try {
        await api.cancelSend(s.id);
      } catch (error) {
        const issue = conflictIssue(error);
        show({ message: t(issue === "expired" || issue === "sending" || issue === "sent" ? "scheduled.tooLate" : "scheduled.actionFailed"), error: true });
        void queryClient.invalidateQueries({ queryKey: ["scheduled"] });
        return false;
      }
      for (const key of ["scheduled", "threads", "views", "thread"]) void queryClient.invalidateQueries({ queryKey: [key] });
      show({ message: reopen(s) ? t("send.undone") : t("send.undoneInDrafts") });
      return true;
    },
    [api, queryClient, reopen, show, t],
  );
}

/**
 * Answers a meeting invitation (TASK-063) with the same undo window and tracking as a send: the countdown toast offers
 * "Razveljavi", then SendTracker reports the outcome and refreshes the card. Transient failures are retried with the
 * same key; a final failure throws the api's error.
 */
export function useRespondInvitation() {
  const api = useApi();
  const { t, tn } = useT();
  const show = useToast((s) => s.show);
  const add = useSends((s) => s.add);
  const undo = useUndoSend();
  return useCallback(
    async (messageId: string, partstat: ReplyPartstat, key: string) => {
      const result = await withRetries(() => api.respondInvitation(messageId, partstat, UNDO_SECONDS, key));
      const now = Date.now();
      const windowMs = Math.min(UNDO_SECONDS * 1000, result.remainingMs ?? Infinity);
      const tracked: TrackedSend = { outboxId: result.outboxId, draftId: "", undoUntil: now + Math.max(0, windowMs - UNDO_MARGIN_MS), startedAt: now, invitation: { messageId } };
      add(tracked);
      if (windowMs - UNDO_MARGIN_MS >= 1000)
        show({ message: t("invite.toast.scheduled"), hint: tn("send.undoHint", Math.floor((tracked.undoUntil - now) / 1000)), undo: () => void undo(tracked), undoLabel: t("send.undoLabel"), until: tracked.undoUntil });
      else show({ message: t("invite.answer.sending"), sticky: true });
      return result;
    },
    [add, api, show, t, tn, undo],
  );
}
