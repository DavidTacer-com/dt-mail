"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../_lib/api-context";
import type { Mailbox, Nudge, NudgeDays, ThreadSummary } from "../_lib/api";
import { replyInit } from "../_lib/compose";
import { useT } from "../_lib/i18n";
import { NUDGES_PREFIX, nudgeDays } from "../_lib/nudges";
import { useToast } from "../_lib/toast";
import { useOpenCompose } from "./Composer";
import { fullDate } from "./MessageCard";
import { Icon } from "./Icon";
import { SettingsSection } from "./SettingsDialog";

/**
 * The reply reminder under a conversation's row in the Inbox (TASK-064, ADR-082): "Sent 3 days ago. No reply yet." with
 * Follow up (reply all to the user's own message, so the same recipients) and Dismiss (the reminder goes for good).
 * Buttons outside the row's link, like the row's other controls.
 */
export function NudgeLine({ nudge, th }: { nudge: Nudge; th: ThreadSummary }) {
  const { t, tn, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const open = useOpenCompose();
  const toast = useToast((s) => s.show);
  const [busy, setBusy] = useState(false);
  const subject = th.subject?.trim() || t("list.noSubject");

  const followUp = async () => {
    setBusy(true);
    try {
      const detail = await queryClient.fetchQuery({ queryKey: ["thread", th.id], queryFn: () => api.thread(th.id), staleTime: 10_000 });
      const meta = detail.messages.find((m) => m.id === nudge.messageId) ?? detail.messages.filter((m) => !m.draft).at(-1);
      if (!meta) throw new Error("no message");
      const body = await queryClient.fetchQuery({ queryKey: ["body", meta.id, "blocked"], queryFn: () => api.messageBody(meta.id, "blocked") }).catch(() => null);
      const own = (queryClient.getQueryData<Mailbox[]>(["mailboxes"]) ?? []).map((m) => m.address.toLowerCase());
      const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
      const header = t("compose.quoteHeader", { name, date: fullDate(meta.sentAt ?? meta.receivedAt, locale) });
      open({ init: replyInit("replyAll", meta, { subject: detail.subject, mailboxId: detail.mailboxId }, own, { header, body: body?.state === "fetched" ? body : null }) });
    } catch {
      toast({ message: t("toast.failed"), error: true });
    } finally {
      setBusy(false);
    }
  };

  const dismiss = useMutation({
    mutationFn: () => api.dismissNudge(nudge.id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: NUDGES_PREFIX });
      queryClient.setQueriesData<Nudge[]>({ queryKey: NUDGES_PREFIX }, (list) => list?.filter((n) => n.id !== nudge.id));
    },
    onSuccess: () => toast({ message: t("nudge.dismissed") }),
    onError: () => toast({ message: t("toast.failed"), error: true }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: NUDGES_PREFIX }),
  });

  const button = "min-h-11 rounded-control border border-line bg-surface px-3 text-sm font-semibold hover:bg-hover disabled:opacity-60 md:min-h-8 md:px-2.5";
  return (
    <div data-nudge className="col-start-2 -mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 pb-2.5 text-sm">
      <span className="flex items-center gap-1.5 font-semibold text-chip-ink">
        <Icon name="reply" size={15} />
        {tn("nudge.sent", nudgeDays(nudge.sentAt, new Date()))}
      </span>
      <span className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void followUp()} aria-label={`${t("nudge.followUp")}: ${subject}`} className={button}>
          {t("nudge.followUp")}
        </button>
        <button type="button" disabled={dismiss.isPending} onClick={() => dismiss.mutate()} aria-label={`${t("nudge.dismiss")}: ${subject}`} className={button}>
          {t("nudge.dismiss")}
        </button>
      </span>
    </div>
  );
}

/**
 * The one bar that stands for all reply reminders at the top of the Inbox (TASK-074, ADR-088): "Awaiting reply (N)",
 * collapsed by default; expanded, the reminder rows follow it and "Dismiss all" closes them in one go.
 */
export function NudgesBar({ nudges, expanded, onToggle }: { nudges: readonly Nudge[]; expanded: boolean; onToggle: () => void }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const dismissAll = useMutation({
    mutationFn: async () => {
      const results = await Promise.allSettled(nudges.map((n) => api.dismissNudge(n.id)));
      if (results.some((r) => r.status === "rejected")) throw new Error("dismiss failed");
    },
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: NUDGES_PREFIX });
      queryClient.setQueriesData<Nudge[]>({ queryKey: NUDGES_PREFIX }, () => []);
    },
    onSuccess: () => toast({ message: t("nudge.dismissedAll") }),
    onError: () => toast({ message: t("toast.failed"), error: true }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: NUDGES_PREFIX }),
  });
  return (
    <li data-nudges-bar className="flex items-center gap-2 border-t border-line bg-chip px-3 text-sm">
      <button type="button" aria-expanded={expanded} data-testid="nudges-toggle" onClick={onToggle} className="flex min-h-11 flex-1 items-center gap-2 rounded-control text-left font-semibold text-chip-ink outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ink md:min-h-9">
        {/* Disclosure convention as in »Moje mape«: closed points right, open points down. */}
        <span aria-hidden data-testid="nudges-chevron" className={`flex transition-transform ${expanded ? "" : "-rotate-90"}`}>
          <Icon name="chevron" size={16} />
        </span>
        <Icon name="reply" size={15} />
        {t("nudge.bar", { count: nudges.length })}
      </button>
      {expanded && (
        <button type="button" disabled={dismissAll.isPending} onClick={() => dismissAll.mutate()} className="min-h-11 rounded-control border border-line bg-surface px-3 text-sm font-semibold hover:bg-hover disabled:opacity-60 md:min-h-8 md:px-2.5">
          {t("nudge.dismissAll")}
        </button>
      )}
    </li>
  );
}

const DAY_OPTIONS: NudgeDays[] = [0, 2, 3, 5, 7];

/** Settings: after how many days without an answer a conversation comes back (off, 2, 3, 5, 7; default 3). */
export function NudgesSection() {
  const { t, tn } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const days = useQuery({ queryKey: ["nudges", "settings"], queryFn: () => api.nudgeDays() });
  const save = useMutation({
    mutationFn: (value: NudgeDays) => api.setNudgeDays(value),
    onSuccess: (value) => {
      queryClient.setQueryData(["nudges", "settings"], value);
      void queryClient.invalidateQueries({ queryKey: NUDGES_PREFIX });
    },
  });
  return (
    <SettingsSection title={t("settings.nudges")} anchor="nudges">
      <p className="text-muted">{t("settings.nudges.hint")}</p>
      <label className="flex flex-wrap items-center gap-3">
        <span>{t("settings.nudges.after")}</span>
        <select
          value={days.data ?? ""}
          disabled={!days.data && days.data !== 0}
          onChange={(e) => save.mutate(Number(e.target.value) as NudgeDays)}
          className="min-h-11 rounded-control border border-field bg-surface px-2 md:min-h-9"
        >
          {DAY_OPTIONS.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? t("settings.nudges.off") : tn("settings.nudges.days", d)}
            </option>
          ))}
        </select>
      </label>
      {(save.isError || days.isError) && (
        <p role="alert" className="text-danger">
          {t("toast.failed")}
        </p>
      )}
    </SettingsSection>
  );
}
