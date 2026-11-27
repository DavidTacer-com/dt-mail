"use client";
import { useId, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AttachmentMeta, Mailbox, MessageMeta } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { replyInit, type ReplyKind } from "../_lib/compose";
import { useCompose } from "../_lib/compose-store";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { MailFrame } from "./MailFrame";

/** A pending body is asked for again with growing gaps; after this many tries it counts as failed. */
const MAX_PENDING_TRIES = 8;

const fullDate = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function fileSize(bytes: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: n < 10 && i > 0 ? 1 : 0 }).format(n)} ${units[i]}`;
}

function Attachments({ items }: { items: AttachmentMeta[] }) {
  const { t, locale } = useT();
  const files = items.filter((a) => !a.inline);
  if (!files.length) return null;
  return (
    <section aria-label={t("read.attachments")} className="mt-8 flex max-w-[560px] flex-wrap gap-2">
      {files.map((a) => {
        const name = a.filename ?? a.mime;
        const body = (
          <>
            {a.previewUrl && a.mime.startsWith("image/") ? (
              // eslint-disable-next-line @next/next/no-img-element -- signed same-origin URL, not an optimisable asset
              <img src={a.previewUrl} alt="" className="size-10 shrink-0 rounded-[3px] object-cover" />
            ) : (
              <Icon name="drafts" size={20} />
            )}
            <span className="min-w-0">
              <span className="block max-w-[28ch] truncate">{name}</span>
              <small className="block text-muted">{fileSize(a.size, locale)}</small>
            </span>
            {a.downloadUrl && <Icon name="download" size={18} />}
          </>
        );
        const chip = "flex max-w-full items-center gap-3 rounded-control border border-line px-3.5 py-2.5";
        // Signed 1 h URLs from the api (TASK-031-3); null when the server cannot sign right now.
        return a.downloadUrl ? (
          <span key={a.id} className="flex items-stretch gap-1">
            <a href={a.downloadUrl} download={a.filename ?? true} title={t("read.download", { name })} className={`${chip} hover:bg-hover`}>
              {body}
            </a>
            {a.previewUrl && (
              <a href={a.previewUrl} target="_blank" rel="noopener noreferrer" className="flex items-center rounded-control border border-line px-3 text-sm font-semibold underline underline-offset-4 hover:bg-hover">
                {t("read.preview")}
              </a>
            )}
          </span>
        ) : (
          <div key={a.id} title={t("read.downloadUnavailable")} aria-disabled="true" className={`${chip} opacity-70`}>
            {body}
          </div>
        );
      })}
    </section>
  );
}

/** Plain-text mail as paragraphs (blank lines), single line breaks kept. */
function TextBody({ text }: { text: string }) {
  const paragraphs = text.replace(/\r\n/g, "\n").split(/\n\s*\n+/).filter((p) => p.trim());
  return (
    <div className="max-w-[35em] font-read text-[17px] leading-[1.65] [overflow-wrap:anywhere]">
      {paragraphs.map((p, i) => (
        <p key={i} className="mb-[0.8em] whitespace-pre-line last:mb-0">
          {p}
        </p>
      ))}
    </div>
  );
}

function Body({ meta }: { meta: MessageMeta }) {
  const { t } = useT();
  const api = useApi();
  const [images, setImages] = useState<"blocked" | "shown">("blocked");
  const queryClient = useQueryClient();
  const body = useQuery({
    queryKey: ["body", meta.id, images],
    queryFn: () => api.messageBody(meta.id, images),
    // Keep the blocked version on screen while the version with images loads (no blank flash).
    placeholderData: keepPreviousData,
    // The worker fetches a pending body; ask again with growing gaps, then give up (the sync feed replaces this).
    refetchInterval: (q) =>
      q.state.data?.state === "pending" && q.state.dataUpdateCount < MAX_PENDING_TRIES ? 2000 * 2 ** Math.min(q.state.dataUpdateCount, 4) : false,
  });
  if (body.isPending) return <p className="text-muted">{t("read.loading")}</p>;
  const data = body.data;
  const tries = queryClient.getQueryState(["body", meta.id, images])?.dataUpdateCount ?? 0;
  const gaveUp = data?.state === "pending" && tries >= MAX_PENDING_TRIES;
  if (body.isError || !data || data.state === "failed" || gaveUp) return <p role="alert" className="text-danger">{t("read.bodyFailed")}</p>;
  if (data.state === "pending") return <p className="text-muted">{t("read.bodyPending")}</p>;
  const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
  return (
    <>
      {data.remoteImages > 0 && images === "blocked" && (
        <div className="mb-4 flex max-w-[560px] flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-line bg-notice px-3.5 py-3 text-sm">
          <Icon name="image" size={18} />
          <span className="flex-1">{t("read.images.blocked")}</span>
          <button type="button" onClick={() => setImages("shown")} className="font-bold underline underline-offset-4">
            {t("read.images.show")}
          </button>
        </div>
      )}
      {data.html ? <MailFrame html={data.html} title={t("read.frameTitle", { name })} /> : <TextBody text={data.text ?? ""} />}
      {data.truncated && <p className="mt-3 text-sm text-muted">{t("read.truncated")}</p>}
    </>
  );
}

/** Reply, reply all, forward: the composer opens with recipients, subject and the quoted body. */
function ReplyBar({ meta, thread }: { meta: MessageMeta; thread: { subject: string | null; mailboxId: string } }) {
  const { t, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const open = useCompose((s) => s.open);
  const [busy, setBusy] = useState(false);
  const start = async (kind: ReplyKind) => {
    setBusy(true);
    // Usually cached (the card shows it); a body that cannot be read leaves the quote empty, not the reply.
    const body = await queryClient
      .fetchQuery({ queryKey: ["body", meta.id, "blocked"], queryFn: () => api.messageBody(meta.id, "blocked") })
      .catch(() => null);
    setBusy(false);
    const own = (queryClient.getQueryData<Mailbox[]>(["mailboxes"]) ?? []).map((m) => m.address);
    const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
    const header = t("compose.quoteHeader", { name, date: fullDate(meta.sentAt ?? meta.receivedAt, locale) });
    open({ init: replyInit(kind, meta, thread, own, { header, body: body?.state === "fetched" ? body : null }) });
  };
  const button = "flex min-h-10 items-center gap-2 rounded-control border border-field px-3.5 font-semibold hover:bg-hover disabled:opacity-60";
  return (
    <div className="mt-6 flex max-w-[560px] flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={() => void start("reply")} className={button}>
        <Icon name="reply" size={18} />
        {t("compose.reply")}
      </button>
      {meta.to.length + meta.cc.length > 1 && (
        <button type="button" disabled={busy} onClick={() => void start("replyAll")} className={button}>
          <Icon name="replyAll" size={18} />
          {t("compose.replyAll")}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => void start("forward")} className={button}>
        <Icon name="forward" size={18} />
        {t("compose.forward")}
      </button>
    </div>
  );
}

/**
 * `open` is read once: a message the user saw open stays open when it becomes read (mark-read refetches the thread).
 * `thread` is given for the message that gets the reply buttons (the latest one that is not a draft).
 */
export function MessageCard({ meta, open, thread }: { meta: MessageMeta; open: boolean; thread?: { subject: string | null; mailboxId: string } }) {
  const { t, locale } = useT();
  const openCompose = useCompose((s) => s.open);
  const nameId = useId();
  const who = (a: { name: string | null; address: string }) => a.name ?? a.address;
  const sender = meta.isSelf ? t("read.me") : meta.from ? who(meta.from) : t("read.noSender");
  const when = meta.sentAt ?? meta.receivedAt;
  const [expanded, setExpanded] = useState(open);

  if (!expanded)
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setExpanded(true)}
        className="flex w-full items-baseline gap-3 border-b border-line py-3.5 text-left hover:bg-hover"
      >
        <span className={`shrink-0 ${meta.seen ? "font-semibold" : "font-bold"}`}>{sender}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{meta.snippet}</span>
        <time dateTime={when} className="shrink-0 text-sm text-muted">{fullDate(when, locale)}</time>
      </button>
    );

  const recipients = [...meta.to, ...meta.cc].map((a) => who(a)).join(", ");
  return (
    <article aria-labelledby={nameId} className="border-b border-line py-5 last:border-b-0">
      <header className="mb-4 flex max-w-[560px] items-start gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-control bg-chip font-bold text-chip-ink">
          {initials(sender)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-3">
            <h3 id={nameId} className="min-w-0 flex-1 truncate font-semibold">
              {sender}
            </h3>
            <time dateTime={when} className="shrink-0 text-[13px] text-muted">{fullDate(when, locale)}</time>
          </div>
          <p className="truncate text-sm text-muted">
            {meta.from && !meta.isSelf && <span>{meta.from.address}</span>}
            {meta.from && !meta.isSelf && recipients && <span aria-hidden> · </span>}
            {recipients && <span>{t("read.to", { names: recipients })}</span>}
          </p>
        </div>
      </header>
      {meta.draft && (
        <p className="mb-3 flex max-w-[560px] flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="rounded-control bg-chip px-2 py-0.5 font-semibold text-chip-ink">{t("compose.draftLabel")}</span>
          {meta.draftId && (
            <button type="button" onClick={() => openCompose({ draftId: meta.draftId! })} className="font-bold underline underline-offset-4">
              {t("compose.editDraft")}
            </button>
          )}
        </p>
      )}
      <Body meta={meta} />
      <Attachments items={meta.attachments} />
      {thread && <ReplyBar meta={meta} thread={thread} />}
    </article>
  );
}
