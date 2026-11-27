"use client";
import { useCallback } from "react";
import { create } from "zustand";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, conflictIssue } from "./api";
import { useApi } from "./api-context";
import { useCompose } from "./compose-store";
import { useT } from "./i18n";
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

/** A send this tab scheduled: tracked until the api reports sent, failed or cancelled. */
export interface TrackedSend {
  outboxId: string;
  draftId: string;
  /** The conversation a reply was written under, so an undo reopens it there. */
  inline?: string;
  /** Local epoch ms when the countdown ends (see UNDO_MARGIN_MS). */
  undoUntil: number;
  startedAt: number;
}

interface SendsState {
  sends: TrackedSend[];
  add(s: TrackedSend): void;
  remove(outboxId: string): void;
}

export const useSends = create<SendsState>((set) => ({
  sends: [],
  add(s) {
    set(({ sends }) => ({ sends: [...sends.filter((x) => x.outboxId !== s.outboxId), s] }));
  },
  remove(outboxId) {
    set(({ sends }) => ({ sends: sends.filter((x) => x.outboxId !== outboxId) }));
  },
}));

/** Why a send request was refused, as the composer shows it. */
export type SendError =
  | { kind: "required" | "invalid" | "tooMany" | "rejected" | "save" | "sending" | "sent" | "gone" | "failed" }
  | { kind: "rateLimited"; retryAfter: number | null };

export function sendErrorOf(error: unknown): SendError {
  if (!(error instanceof ApiError)) return { kind: "failed" };
  if (error.status === 429) return { kind: "rateLimited", retryAfter: error.retryAfter };
  if (error.status === 404) return { kind: "gone" };
  if (error.status === 409) {
    const issue = conflictIssue(error);
    return { kind: issue === "sent" ? "sent" : "sending" };
  }
  if (error.status === 400) {
    const to = error.details.find((d) => d.field === "to");
    if (to?.issue === "required") return { kind: "required" };
    if (to?.issue === "too_many") return { kind: "tooMany" };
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
    (s: Pick<TrackedSend, "draftId" | "inline">) => {
      queryClient.removeQueries({ queryKey: ["draft", s.draftId] });
      // Focus returns to the main area when this window closes (the toast that opened it is gone by then).
      return open({ draftId: s.draftId, ...(s.inline ? { inline: s.inline } : {}), opener: document.getElementById("main") });
    },
    [open, queryClient],
  );
}

/** Undo of one tracked send from the countdown toast (also by "z"). */
function useUndoSend() {
  const api = useApi();
  const { t } = useT();
  const show = useToast((s) => s.show);
  const remove = useSends((s) => s.remove);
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
      show({ message: reopen(s) ? t("send.undone") : t("send.undoneInDrafts") });
    },
    [api, remove, reopen, show, t],
  );
  return undo;
}

/**
 * Sends a saved draft with the undo window: the countdown toast offers "Razveljavi" until shortly before `sendAt`,
 * then SendTracker reports the outcome. Throws the api's error (the composer shows it and stays open).
 */
export function useSendDraft() {
  const api = useApi();
  const { t, tn } = useT();
  const show = useToast((s) => s.show);
  const add = useSends((s) => s.add);
  const undo = useUndoSend();
  return useCallback(
    async (draftId: string, opts: { inline?: string; key: string }) => {
      const result = await api.sendDraft(draftId, UNDO_SECONDS, opts.key);
      const now = Date.now();
      // Never longer than the window asked for; shorter when the server says less is left (a replayed answer).
      const windowMs = Math.min(UNDO_SECONDS * 1000, result.remainingMs ?? Infinity);
      const tracked: TrackedSend = {
        outboxId: result.outboxId,
        draftId,
        ...(opts.inline ? { inline: opts.inline } : {}),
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
    [add, api, show, t, tn, undo],
  );
}
