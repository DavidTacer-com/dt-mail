"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppSend } from "../_lib/api/types";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";

const button = "min-h-11 shrink-0 rounded-control px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";

/**
 * Sends a connected AI app scheduled (TASK-042c, ADR-076): "Claude bo poslal: <zadeva> — Razveljavi" with the seconds left
 * and the recipients new to the user, until the undo window ends. Razveljavi cancels the send; the draft stays in Osnutki.
 * The list comes from the api (live sync refreshes it when an app schedules or a send is cancelled; it also polls while
 * something waits). The app name is its own and not verified.
 */
export function AppSendsNotice() {
  const api = useApi();
  const { t } = useT();
  const queryClient = useQueryClient();
  const show = useToast((s) => s.show);
  const query = useQuery({ queryKey: ["app-sends"], queryFn: () => api.appSends(), refetchInterval: (q) => ((q.state.data?.length ?? 0) > 0 ? 5_000 : 30_000) });
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const items = (query.data ?? []).filter((s) => Date.parse(s.sendAt) > now);
  const waiting = items.length > 0;

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);

  async function cancel(s: AppSend) {
    setBusy((b) => new Set(b).add(s.outboxId));
    try {
      await api.cancelSend(s.outboxId);
      queryClient.setQueryData<AppSend[]>(["app-sends"], (d) => d?.filter((x) => x.outboxId !== s.outboxId));
      for (const key of ["threads", "views", "folders"]) void queryClient.invalidateQueries({ queryKey: [key] });
      show({ message: t("appSend.cancelled") });
    } catch {
      show({ message: t("send.undoFailed"), error: true });
      void query.refetch();
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(s.outboxId);
        return next;
      });
    }
  }

  if (!waiting) return null;
  return (
    <section aria-label={t("appSend.region")} data-testid="app-sends" className="fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-50 mx-auto flex w-[min(560px,calc(100%-1rem))] flex-col gap-2">
      {items.map((s) => {
        const left = Math.max(0, Math.ceil((Date.parse(s.sendAt) - now) / 1000));
        return (
          <div key={s.outboxId} role="status" data-testid="app-send" className="flex items-center gap-3 rounded-control border border-line bg-surface p-3 text-ink shadow-lg">
            <div className="min-w-0 flex-1">
              <p className="font-semibold break-words">{t("appSend.notice", { app: s.clientName ?? t("push.appSend.unknownApp"), subject: s.subject.trim() || t("list.noSubject") })}</p>
              <p className="text-sm text-muted">{t("appSend.in", { count: left })}</p>
              {s.newRecipients.length > 0 && (
                <p data-testid="app-send-new" className="text-sm break-all text-danger">
                  {t("appSend.newRecipients", { list: s.newRecipients.join(", ") })}
                </p>
              )}
            </div>
            <button type="button" disabled={busy.has(s.outboxId)} onClick={() => void cancel(s)} className={`${button} bg-ink text-inverse hover:opacity-90`}>
              {t("toast.undo")}
            </button>
          </div>
        );
      })}
    </section>
  );
}
