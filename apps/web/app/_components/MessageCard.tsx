"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AttachmentMeta, MessageMeta } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { MailFrame } from "./MailFrame";

const fullDate = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

function size(bytes: number, locale: string): string {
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
    <section aria-label={t("read.attachments")} className="mt-4 flex flex-wrap gap-2">
      {files.map((a) => (
        // Download needs a signed URL from the api (asked of stream A2/B2); until then the chip only describes the file.
        <div key={a.id} title={t("read.downloadSoon")} className="flex items-center gap-3 rounded-control border border-line px-3.5 py-2.5">
          <Icon name="drafts" size={20} />
          <span className="min-w-0">
            <span className="block max-w-[28ch] truncate">{a.filename ?? a.mime}</span>
            <small className="block text-muted">{size(a.size, locale)}</small>
          </span>
        </div>
      ))}
    </section>
  );
}

function Body({ meta }: { meta: MessageMeta }) {
  const { t } = useT();
  const api = useApi();
  const [images, setImages] = useState<"blocked" | "shown">("blocked");
  const body = useQuery({
    queryKey: ["body", meta.id, images],
    queryFn: () => api.messageBody(meta.id, images),
    // A pending body is fetched by the worker; ask again until it is there (the sync feed replaces this, TASK-017).
    refetchInterval: (q) => (q.state.data?.state === "pending" ? 4000 : false),
  });
  if (body.isPending) return <p className="text-muted">{t("read.loading")}</p>;
  if (body.isError || body.data.state === "failed") return <p role="alert" className="text-danger">{t("read.bodyFailed")}</p>;
  if (body.data.state === "pending") return <p className="text-muted">{t("read.bodyPending")}</p>;
  const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
  return (
    <>
      {body.data.remoteImages > 0 && images === "blocked" && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-line bg-notice px-3.5 py-3 text-sm">
          <Icon name="read" size={18} />
          <span className="flex-1">{t("read.images.blocked")}</span>
          <button type="button" onClick={() => setImages("shown")} className="font-bold underline underline-offset-4">
            {t("read.images.show")}
          </button>
        </div>
      )}
      {body.data.html ? (
        <MailFrame html={body.data.html} title={t("read.frameTitle", { name })} />
      ) : (
        <div className="max-w-[35em] font-read text-[17px] leading-[1.65] whitespace-pre-wrap [overflow-wrap:anywhere]">{body.data.text}</div>
      )}
      {body.data.truncated && <p className="mt-3 text-sm text-muted">{t("read.truncated")}</p>}
    </>
  );
}

export function MessageCard({ meta, open }: { meta: MessageMeta; open: boolean }) {
  const { t, locale } = useT();
  const who = (a: { name: string | null; address: string }) => a.name ?? a.address;
  const sender = meta.isSelf ? t("read.me") : meta.from ? who(meta.from) : t("read.noSender");
  const when = meta.sentAt ?? meta.receivedAt;
  const [expanded, setExpanded] = useState(open);
  useEffect(() => setExpanded(open), [open]);

  if (!expanded)
    return (
      <button
        type="button"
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
    <article className="border-b border-line py-5 last:border-b-0">
      <header className="mb-4 flex items-start gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-control bg-chip font-bold text-chip-ink">
          {initials(sender)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {sender}
            {meta.from && !meta.isSelf && <span className="ml-2 font-normal text-muted">{meta.from.address}</span>}
          </p>
          {recipients && <p className="truncate text-sm text-muted">{t("read.to", { names: recipients })}</p>}
        </div>
        <time dateTime={when} className="shrink-0 text-sm text-muted">{fullDate(when, locale)}</time>
      </header>
      <Body meta={meta} />
      <Attachments items={meta.attachments} />
    </article>
  );
}
