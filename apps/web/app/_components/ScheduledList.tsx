"use client";
import { useQueryClient } from "@tanstack/react-query";
import { conflictIssue, type ScheduledSend } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { scheduleLabel, useSchedule } from "../_lib/schedule";
import { useScheduledFailures, useScheduledSends } from "../_lib/scheduled";
import { failureKey, useCancelScheduled, useReopen, useSends } from "../_lib/send";
import { useToast } from "../_lib/toast";
import { Icon } from "./Icon";

const action = "min-h-11 rounded-control border border-line px-3 text-sm font-semibold hover:bg-hover md:min-h-9";

/**
 * Načrtovano (TASK-065, ADR-083): the scheduled sends, soonest first, each with its time and Spremeni čas, Pošlji zdaj
 * and Prekliči pošiljanje (the draft opens again); one that failed says why and opens its draft. Not a thread list:
 * a scheduled message is a draft waiting in the outbox, not mail in a folder.
 */
export function ScheduledList() {
  const { t, locale } = useT();
  const api = useApi();
  const query = useScheduledSends();
  const queryClient = useQueryClient();
  const show = useToast((s) => s.show);
  const cancel = useCancelScheduled();
  const reopen = useReopen();
  const track = useSends((s) => s.add);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["scheduled"] });
  };
  const refused = (error: unknown) => {
    const issue = conflictIssue(error);
    show({ message: t(issue === "expired" || issue === "sending" || issue === "sent" ? "scheduled.tooLate" : "scheduled.actionFailed"), error: true });
    refresh();
  };
  const change = (s: ScheduledSend) =>
    useSchedule.getState().ask({
      initial: new Date(s.sendAt),
      change: true,
      onPick: (at) =>
        void api.rescheduleSend(s.id, at.toISOString()).then((r) => {
          show({ message: t("scheduled.changed", { time: scheduleLabel(r.sendAt, locale) }) });
          refresh();
        }, refused),
    });
  const sendNow = (s: ScheduledSend) =>
    void api.rescheduleSend(s.id, "now").then(() => {
      // Followed like a send from the composer: "Pošiljanje …", then sent or why not.
      const now = Date.now();
      track({ outboxId: s.id, draftId: s.draftId, undoUntil: now, startedAt: now });
      refresh();
    }, refused);

  const items = query.data ?? [];
  return (
    <section aria-labelledby="list-title" className="flex min-h-0 flex-col bg-surface xl:col-span-2">
      <header className="px-4 pt-4 pb-3 md:px-5 md:pt-6">
        <h1 id="list-title" tabIndex={-1} className="font-read text-[26px] font-semibold outline-none">
          {t("view.scheduled")}
        </h1>
      </header>
      {query.isError ? (
        <div role="alert" className="border-t border-line px-5 py-4">
          <p className="text-danger">{t("shell.loadError")}</p>
          <button type="button" className="mt-2 font-semibold underline underline-offset-4" onClick={() => void query.refetch()}>
            {t("shell.retry")}
          </button>
        </div>
      ) : !query.data ? (
        <p className="border-t border-line px-5 py-6 text-muted">{t("list.loading")}</p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 border-t border-line px-6 py-12 text-center">
          <Icon name="scheduled" size={32} />
          <p className="font-read text-xl font-semibold">{t("scheduled.empty")}</p>
          <p className="max-w-sm text-muted">{t("scheduled.emptyHint")}</p>
        </div>
      ) : (
        <ul aria-label={t("scheduled.list")} className="min-h-0 overflow-y-auto border-t border-line">
          {items.map((s) => {
            const names = s.to.map((a) => a.name || a.address).join(", ");
            return (
              <li key={s.id} data-scheduled={s.state} className="flex flex-col gap-1 border-b border-line px-4 py-3 md:px-5">
                <p className="truncate text-sm text-muted">
                  {names}
                  {s.recipients > s.to.length && ` ${t("scheduled.more", { count: s.recipients - s.to.length })}`}
                </p>
                <p className="truncate font-semibold">{s.subject || t("list.noSubject")}</p>
                {s.state === "failed" ? (
                  <p className="text-sm text-danger">
                    <span className="font-bold">{t("scheduled.failed")}</span> · {t(failureKey(s.errorCode))}
                  </p>
                ) : (
                  <p className="flex items-center gap-1.5 text-sm text-ink">
                    <Icon name="scheduled" size={16} />
                    {s.state === "sending" ? t("scheduled.sending") : t("scheduled.sendsAt", { time: scheduleLabel(s.sendAt, locale) })}
                  </p>
                )}
                <div className="mt-1 flex flex-wrap gap-2">
                  {s.state === "failed" ? (
                    <button type="button" className={action} onClick={() => reopen(s)}>
                      {t("send.openDraft")}
                    </button>
                  ) : s.state === "scheduled" ? (
                    <>
                      <button type="button" className={action} onClick={() => change(s)}>
                        {t("scheduled.change")}
                      </button>
                      <button type="button" className={action} onClick={() => sendNow(s)}>
                        {t("scheduled.sendNow")}
                      </button>
                      <button type="button" className={`${action} text-danger`} onClick={() => void cancel(s)}>
                        {t("scheduled.cancel")}
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Mounted in the shell: a scheduled send this tab saw fail is said like any failed send, with "Odpri osnutek". */
export function ScheduledFailures() {
  const { t } = useT();
  const show = useToast((s) => s.show);
  const reopen = useReopen();
  useScheduledFailures((s) => show({ title: t("scheduled.failedTitle"), message: t(failureKey(s.errorCode)), error: true, sticky: true, action: { label: t("send.openDraft"), run: () => void reopen(s) } }));
  return null;
}
