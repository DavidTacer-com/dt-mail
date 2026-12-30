"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type AutoReply } from "../_lib/api/types";
import { useApi } from "../_lib/api-context";
import { AUTO_REPLY_KEY, draftOf, inputOf, problemOf, problemOfIssue, type AutoReplyDraft, type AutoReplyProblem, type MailboxChoice } from "../_lib/auto-reply";
import { useT } from "../_lib/i18n";
import { useMailboxes } from "../_lib/use-mailboxes";
import { SettingsSection, useSettings } from "./SettingsDialog";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";
const field = "min-h-11 w-full rounded-control border border-line bg-paper px-3 md:min-h-10";
const area = "min-h-32 w-full rounded-control border border-line bg-paper px-3 py-2";

/**
 * Settings → Samodejni odgovor (TASK-083, ADR-091): on/off, optional first and last day, the shared subject and text,
 * the mailboxes that answer (ticks) and, per mailbox, its own subject and text. Saved as one setting.
 */
export function AutoReplySection() {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const { list: mailboxes } = useMailboxes();
  const ids = useMemo(() => mailboxes.map((m) => m.id), [mailboxes]);
  const open = useSettings((s) => s.open);
  const stored = useQuery({ queryKey: AUTO_REPLY_KEY, queryFn: () => api.autoReply() });
  const [draft, setDraft] = useState<AutoReplyDraft | null>(null);
  const [problem, setProblem] = useState<AutoReplyProblem | "failed" | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();

  // The form starts from the stored setting each time the settings open (once it and the mailboxes are known); a save
  // does not reset it.
  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current || !stored.data || !ids.length) return;
    started.current = true;
    setDraft(draftOf(stored.data, ids));
    setProblem(null);
    setSaved(false);
  }, [open, stored.data, ids]);

  const save = useMutation({
    mutationFn: (d: AutoReplyDraft) => api.setAutoReply(inputOf(d, ids)),
    onSuccess: (r: AutoReply) => {
      queryClient.setQueryData(AUTO_REPLY_KEY, r);
      setSaved(true);
    },
    onError: (e) => setProblem((e instanceof ApiError ? problemOfIssue(e.details?.[0]?.field, e.details?.[0]?.issue) : null) ?? "failed"),
  });

  const d = draft;
  const set = (patch: Partial<AutoReplyDraft>) => {
    setSaved(false);
    setProblem(null);
    setDraft((x) => (x ? { ...x, ...patch } : x));
  };
  const setBox = (boxId: string, patch: Partial<MailboxChoice>) => d && set({ mailboxes: { ...d.mailboxes, [boxId]: { ...d.mailboxes[boxId]!, ...patch } } });

  return (
    <SettingsSection title={t("settings.autoReply")} anchor="auto-reply">
      <p className="text-muted">{t("settings.autoReply.hint")}</p>
      {stored.isError && (
        <p role="alert" className="text-danger">
          {t("settings.autoReply.loadError")}
        </p>
      )}
      {d && (
        <form
          data-testid="auto-reply-form"
          aria-labelledby={`${id}-on`}
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const p = problemOf(d, ids, new Date());
            if (p) return setProblem(p);
            save.mutate(d);
          }}
        >
          <label className="flex min-h-11 items-center gap-3 font-semibold">
            <input id={`${id}-on`} type="checkbox" data-testid="auto-reply-enabled" className="size-5 accent-ink" checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            {t("settings.autoReply.enabled")}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t("settings.autoReply.firstDay")}</span>
              <input type="date" data-testid="auto-reply-first" value={d.firstDay} onChange={(e) => set({ firstDay: e.target.value })} className={field} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t("settings.autoReply.lastDay")}</span>
              <input type="date" data-testid="auto-reply-last" value={d.lastDay} min={d.firstDay || undefined} onChange={(e) => set({ lastDay: e.target.value })} className={field} />
            </label>
          </div>
          <p className="-mt-1 text-sm text-muted">{t("settings.autoReply.daysHint")}</p>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t("settings.autoReply.subject")}</span>
            <input type="text" data-testid="auto-reply-subject" maxLength={200} value={d.subject} placeholder={t("settings.autoReply.subjectPlaceholder")} onChange={(e) => set({ subject: e.target.value })} className={field} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t("settings.autoReply.body")}</span>
            <textarea data-testid="auto-reply-body" maxLength={10_000} value={d.body} placeholder={t("settings.autoReply.bodyPlaceholder")} onChange={(e) => set({ body: e.target.value })} className={area} />
          </label>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-semibold">{t("settings.autoReply.mailboxes")}</legend>
            {mailboxes.map((m) => {
              const c = d.mailboxes[m.id];
              if (!c) return null;
              return (
                <div key={m.id} data-testid="auto-reply-mailbox" className="flex flex-col gap-1">
                  <label className="flex min-h-11 items-center gap-3">
                    <input type="checkbox" className="size-5 accent-ink" checked={c.on} onChange={(e) => setBox(m.id, { on: e.target.checked })} />
                    <span className="truncate">{m.address}</span>
                  </label>
                  {c.on && (
                    <label className="ml-8 flex min-h-11 items-center gap-3 text-sm">
                      <input type="checkbox" data-testid="auto-reply-own" className="size-5 accent-ink" checked={c.own} onChange={(e) => setBox(m.id, { own: e.target.checked, ...(e.target.checked && !c.body ? { subject: d.subject, body: d.body } : {}) })} />
                      {t("settings.autoReply.own")}
                    </label>
                  )}
                  {c.on && c.own && (
                    <div className="ml-8 flex flex-col gap-2 rounded-control border border-line p-3">
                      <label className="flex flex-col gap-1">
                        <span className="text-sm font-semibold">{t("settings.autoReply.subject")}</span>
                        <input type="text" data-testid="auto-reply-own-subject" maxLength={200} value={c.subject} placeholder={t("settings.autoReply.subjectPlaceholder")} onChange={(e) => setBox(m.id, { subject: e.target.value })} className={field} />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm font-semibold">{t("settings.autoReply.body")}</span>
                        <textarea data-testid="auto-reply-own-body" maxLength={10_000} value={c.body} onChange={(e) => setBox(m.id, { body: e.target.value })} className={area} />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </fieldset>
          {problem && (
            <p role="alert" className="text-danger">
              {t(`settings.autoReply.problem.${problem}`)}
            </p>
          )}
          {saved && !problem && (
            <p role="status" className="text-sm text-muted">
              {t(stored.data?.active ? "settings.autoReply.savedActive" : stored.data?.enabled ? "settings.autoReply.savedLater" : "settings.autoReply.savedOff")}
            </p>
          )}
          <button type="submit" data-testid="auto-reply-save" disabled={save.isPending} className={`${button} self-start bg-ink px-4 text-inverse hover:opacity-90`}>
            {t("settings.autoReply.save")}
          </button>
        </form>
      )}
    </SettingsSection>
  );
}

/** On top of the mail list while the automatic reply answers (Gmail-like): what is on, Uredi and Izklopi. */
export function AutoReplyBar() {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const show = useSettings((s) => s.show);
  const stored = useQuery({ queryKey: AUTO_REPLY_KEY, queryFn: () => api.autoReply(), staleTime: 60_000 });
  const off = useMutation({
    mutationFn: (r: AutoReply) => api.setAutoReply({ enabled: false, startsAt: r.startsAt, endsAt: r.endsAt, subject: r.subject, body: r.body, mailboxes: r.mailboxes }),
    onSuccess: (r) => queryClient.setQueryData(AUTO_REPLY_KEY, r),
  });
  const r = stored.data;
  if (!r?.active) return null;
  return (
    <div data-testid="auto-reply-bar" role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-chip/40 px-4 py-2 text-sm md:px-5">
      <span className="font-semibold">{t("autoReply.bar")}</span>
      <span className="ml-auto flex gap-1">
        <button type="button" className={`${button} px-3 underline underline-offset-4 hover:bg-hover`} onClick={() => show("auto-reply")}>
          {t("autoReply.edit")}
        </button>
        <button type="button" data-testid="auto-reply-off" disabled={off.isPending} className={`${button} px-3 underline underline-offset-4 hover:bg-hover`} onClick={() => off.mutate(r)}>
          {t("autoReply.off")}
        </button>
      </span>
    </div>
  );
}
