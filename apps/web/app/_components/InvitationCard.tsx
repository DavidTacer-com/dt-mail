"use client";
import { useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type Invitation, type MessageMeta, type ReplyPartstat } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { googleCalendarUrl, readerTimeZone, recurrenceText, whenOf } from "../_lib/invitation";
import { useRespondInvitation } from "../_lib/send";
import { useToast } from "../_lib/toast";
import { Icon } from "./Icon";

const ANSWERS: { partstat: ReplyPartstat; key: "invite.accept" | "invite.tentative" | "invite.decline" }[] = [
  { partstat: "ACCEPTED", key: "invite.accept" },
  { partstat: "TENTATIVE", key: "invite.tentative" },
  { partstat: "DECLINED", key: "invite.decline" },
];

/**
 * The meeting invitation of a message (TASK-063, ADR-081), above its body: what, when (in the reader's zone, the
 * organizer's noted), where, who, how it repeats; Accept / Tentative / Decline when the organizer asks this user for an
 * answer, the answer given (changeable), "Add to calendar" (the .ics) and a Google Calendar link. A cancellation says so;
 * a REPLY lists who answered what. Nothing shows when the api cannot read the calendar part: it stays an attachment.
 */
export function InvitationCard({ meta }: { meta: MessageMeta }) {
  const api = useApi();
  const { t, tn, locale } = useT();
  const titleId = useId();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const respond = useRespondInvitation();
  const [busy, setBusy] = useState<ReplyPartstat | null>(null);
  /** One key per answer until it succeeds: a retry after a lost reply is replayed, not sent twice. */
  const key = useRef<{ partstat: ReplyPartstat; key: string } | null>(null);
  const query = useQuery({
    queryKey: ["invitation", meta.id],
    queryFn: () => api.invitation(meta.id),
    staleTime: 60_000,
    retry: (n, error) => !(error instanceof ApiError && error.status < 500) && n < 2,
  });
  const inv = query.data;
  if (!inv) return null;

  const answer = async (partstat: ReplyPartstat) => {
    if (busy) return;
    if (key.current?.partstat !== partstat) key.current = { partstat, key: crypto.randomUUID() };
    setBusy(partstat);
    try {
      const r = await respond(meta.id, partstat, key.current.key);
      key.current = null;
      queryClient.setQueryData<Invitation>(["invitation", meta.id], (old) => (old ? { ...old, response: { partstat, state: "scheduled", outboxId: r.outboxId } } : old));
    } catch {
      toast({ message: t("invite.toast.failed"), error: true });
    } finally {
      setBusy(null);
    }
  };

  const when = whenOf(inv.start, inv.end, locale, readerTimeZone(), t("invite.allDay"));
  const download = meta.attachments.find((a) => a.id === inv.attachmentId)?.downloadUrl ?? null;
  const title = inv.summary ?? t("invite.noTitle");
  const current = inv.response;
  const offerAdd = !inv.cancelled && inv.method !== "REPLY";
  const link = "inline-flex min-h-9 items-center gap-1.5 rounded-control px-2 font-semibold underline underline-offset-4 hover:bg-hover max-md:min-h-11";

  return (
    <section aria-labelledby={titleId} data-invitation className="mb-5 rounded-control border border-line bg-hover/40 px-4 py-3.5">
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-control bg-chip text-chip-ink">
          <Icon name="calendar" size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">{t("invite.label")}</p>
          <h4 id={titleId} className={`font-semibold break-words ${inv.cancelled ? "line-through" : ""}`}>
            {title}
          </h4>
          {inv.cancelled && (
            <p role="status" className="mt-1 font-semibold text-danger">
              {t("invite.cancelled")}
            </p>
          )}
          <div className="mt-2 grid gap-1 text-sm">
            <div data-when>
              <p>{when.text}</p>
              {when.original && <p className="text-muted">{t("invite.originalTime", { time: when.original.time, zone: when.original.zone })}</p>}
              {when.floatingZone && <p className="text-muted">{t("invite.floating", { zone: when.floatingZone })}</p>}
            </div>
            {(inv.recurrence || inv.occurrence) && (
              <p data-recurrence className="text-muted">
                {inv.recurrence ? recurrenceText(inv.recurrence, locale, t, tn) : t("invite.occurrence")}
              </p>
            )}
            {inv.location && <p className="break-words">{inv.location}</p>}
            {inv.organizer && (
              <p className="text-muted">
                {t("invite.organizer", { name: inv.organizer.name ?? inv.organizer.address })}
                {inv.attendeeCount > 0 && <> · {tn("invite.guests", inv.attendeeCount)}</>}
              </p>
            )}
          </div>

          {inv.answers.length > 0 && (
            <div className="mt-3 text-sm">
              <p className="font-semibold">{t("invite.answers")}</p>
              <ul data-answers className="mt-1 grid gap-0.5">
                {inv.answers.map((a) => (
                  <li key={a.address}>
                    {a.name ?? a.address} — {t(`invite.partstat.${a.partstat}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {inv.canRespond && (
            <div className="mt-3">
              <p className="text-sm font-semibold">{t("invite.question")}</p>
              <div role="group" aria-label={t("invite.question")} className="mt-1.5 flex flex-wrap gap-2">
                {ANSWERS.map((a) => (
                  <button
                    key={a.partstat}
                    type="button"
                    aria-pressed={current?.partstat === a.partstat}
                    disabled={busy !== null}
                    onClick={() => void answer(a.partstat)}
                    className="min-h-10 rounded-control border border-field px-3.5 font-semibold hover:bg-hover disabled:opacity-60 aria-pressed:border-ink aria-pressed:bg-selected max-md:min-h-11"
                  >
                    {t(a.key)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {current && (
            <p role="status" data-response className="mt-2 text-sm">
              {current.state === "scheduled" || current.state === "sending" ? t("invite.answer.sending") : t(`invite.answer.${current.partstat}`)}
            </p>
          )}
          {inv.canRespond && inv.respondAs && <p className="mt-1 text-xs text-muted">{t("invite.respondAs", { address: inv.respondAs.address })}</p>}

          {offerAdd && (
            <div className="mt-3 -ml-2 flex flex-wrap gap-x-2">
              {download && (
                <a href={download} download className={link}>
                  <Icon name="plus" size={16} />
                  {t("invite.add")}
                </a>
              )}
              <a href={googleCalendarUrl(inv)} target="_blank" rel="noopener noreferrer" className={link}>
                {t("invite.google")}
              </a>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
