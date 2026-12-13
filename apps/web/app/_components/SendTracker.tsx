"use client";
import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, type Outbox } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { failureKey, GIVE_UP_MS, pollDelay, SLOW_MS, UNDO_MARGIN_MS, useReopen, useSends, type TrackedSend } from "../_lib/send";
import { useToast } from "../_lib/toast";

/** Follows one send after its undo window: polls GET /outbox/:id and reports sent or failed once. */
function Tracked({ send }: { send: TrackedSend }) {
  const api = useApi();
  const { t } = useT();
  const queryClient = useQueryClient();
  const show = useToast((s) => s.show);
  const remove = useSends((s) => s.remove);
  const forget = useSends((s) => s.forget);
  const reopen = useReopen();

  // The handlers change identity with the locale; the poll loop below must not restart for that.
  const onOutcome = useCallback(
    (row: Outbox) => {
      remove(send.outboxId);
      if (send.invitation) {
        // An invitation answer (TASK-063): the card shows where it stands; a failure says so, there is no draft to open.
        void queryClient.invalidateQueries({ queryKey: ["invitation", send.invitation.messageId] });
        if (row.state === "sent") show({ message: t("invite.toast.sent") });
        else if (row.state === "failed") show({ message: t("invite.toast.failed"), error: true, sticky: true });
        return;
      }
      // Not sent after all: the draft is (or comes back) in Drafts.
      if (row.state !== "sent") forget(send.draftId);
      if (row.state === "cancelled") return; // undone in another tab
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["thread"] });
      // Pošlji zdaj in Načrtovano is followed here too (TASK-065).
      void queryClient.invalidateQueries({ queryKey: ["scheduled"] });
      if (row.state === "sent") {
        queryClient.removeQueries({ queryKey: ["draft", send.draftId] });
        show({ message: t("send.sent") });
      } else {
        show({ title: t(row.errorCode === "smtp_unknown" ? "send.failed.unknownTitle" : "send.failed.title"), message: t(failureKey(row.errorCode)), error: true, sticky: true, action: { label: t("send.openDraft"), run: () => void reopen(send) } });
      }
    },
    [forget, queryClient, remove, reopen, send, show, t],
  );

  const outcomeRef = useRef(onOutcome);
  outcomeRef.current = onOutcome;
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let noted: "sending" | "slow" | null = null;
    const toastIds: number[] = [];
    const note = (kind: "sending" | "slow") => {
      if (noted === kind) return;
      const current = useToast.getState().toast;
      // Only replace this send's own notes (or nothing): another toast the user is reading stays.
      if (current && !toastIds.includes(current.id) && current.until !== send.undoUntil) return;
      noted = kind;
      toastIds.push(show(kind === "sending" ? { message: tRef.current("send.sending"), sticky: true } : { message: tRef.current("send.slow") }));
    };
    /** A sticky "sending" note must not outlive this send's tracking. */
    const clearNotes = () => toastIds.forEach((id) => useToast.getState().dismiss(id));
    const poll = async () => {
      if (stopped) return;
      const elapsed = Date.now() - send.undoUntil;
      try {
        const row = await api.outbox(send.outboxId);
        if (stopped) return;
        if (row.state === "sent" || row.state === "failed" || row.state === "cancelled") {
          stopped = true;
          if (row.state === "cancelled") clearNotes();
          outcomeRef.current(row);
          return;
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          stopped = true;
          clearNotes();
          remove(send.outboxId);
          return;
        }
        // Offline or 5xx: try again; the send itself runs on the server either way.
      }
      if (stopped) return;
      if (elapsed >= GIVE_UP_MS) {
        clearNotes();
        remove(send.outboxId); // the Sent folder shows it once it went; nothing more to say here
        return;
      }
      note(elapsed >= SLOW_MS ? "slow" : "sending");
      timer = setTimeout(() => void poll(), pollDelay(elapsed));
    };
    timer = setTimeout(() => void poll(), Math.max(0, send.undoUntil - Date.now()) + UNDO_MARGIN_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearNotes();
    };
    // One poll loop per send; the latest handlers are read through refs.
  }, [api, remove, send.outboxId, send.undoUntil, show]);
  return null;
}

/** Mounted once in the shell: follows every send this tab scheduled (a reload stops following; the send goes on). */
export function SendTracker() {
  const sends = useSends((s) => s.sends);
  return (
    <>
      {sends.map((s) => (
        <Tracked key={s.outboxId} send={s} />
      ))}
    </>
  );
}
