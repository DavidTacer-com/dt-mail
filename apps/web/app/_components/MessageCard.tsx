"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type AttachmentMeta, type Mailbox, type MessageMeta } from "../_lib/api";
import { useToast } from "../_lib/toast";
import { useApi } from "../_lib/api-context";
import { replyInit, type ReplyKind } from "../_lib/compose";
import { ago, fileSize, messageDate } from "../_lib/format";
import { useOpenCompose } from "./Composer";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";
import { useSettings } from "./SettingsDialog";
import { useRulePrefill } from "../_lib/rules";
import { PersonPopover } from "./PersonPopover";
import { DraftBadge } from "./DraftBadge";
import { UnsubscribeButton } from "./UnsubscribeButton";
import { MailFrame } from "./MailFrame";
import { QuoteToggle } from "./QuoteToggle";
import { isForwardSubject, splitQuotedHtml, splitQuotedText } from "@dt-mail/mail-html/quote";
import { AttachmentPreview, canPreview } from "./AttachmentPreview";
import { InvitationCard } from "./InvitationCard";
import { hasCalendarPart } from "../_lib/invitation";
import { prefersOriginal, rememberOriginal } from "../_lib/colour-pref";
import { useAppTheme } from "../_lib/use-app-theme";

/** A pending body is asked for again with growing gaps; after this many tries it counts as failed. */
const MAX_PENDING_TRIES = 8;

export const fullDate = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** The details block's date: weekday, date and time down to the second. */
const longDate = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium", hourCycle: "h23" }).format(new Date(iso));

/** "Name <address>" as plain text (selectable), the address alone when the message names nobody. */
function Full({ a }: { a: { name: string | null; address: string } }) {
  return (
    <>
      {a.name && <span>{a.name} </span>}
      <span className={a.name ? "text-muted" : ""}>{a.name ? `<${a.address}>` : a.address}</span>
    </>
  );
}

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}


/** The card's picture: a thumbnail for images (the session preview, TASK-053), else a file icon; the icon also when the image fails. */
function Thumb({ item }: { item: AttachmentMeta }) {
  const api = useApi();
  const [broken, setBroken] = useState(false);
  if (item.previewKind !== "image" || broken) return <Icon name="drafts" size={20} />;
  // eslint-disable-next-line @next/next/no-img-element -- session-only same-origin URL, not an optimisable asset
  return <img src={api.attachmentPreviewUrl(item.id)} alt="" loading="lazy" onError={() => setBroken(true)} className="size-10 shrink-0 rounded-[3px] object-cover" />;
}

/**
 * The message's attachments as cards. A card the api offers a preview for (`previewKind`, TASK-053) opens the preview
 * overlay; its download is the separate icon beside it. Any other card is a download link as a whole.
 */
function Attachments({ items }: { items: AttachmentMeta[] }) {
  const { t, locale } = useT();
  const [open, setOpen] = useState<number | null>(null);
  const files = items.filter((a) => !a.inline);
  const previewable = files.filter(canPreview);
  if (!files.length) return null;
  return (
    <section aria-label={t("read.attachments")} className="mt-8 flex flex-wrap gap-2">
      {files.map((a) => {
        const name = a.filename ?? a.mime;
        const body = (
          <>
            <Thumb item={a} />
            <span className="min-w-0 text-left">
              <span className="block max-w-[28ch] truncate">{name}</span>
              <small className="block text-muted">{fileSize(a.size, locale)}</small>
            </span>
          </>
        );
        const chip = "flex max-w-full items-center gap-3 rounded-control border border-line px-3.5 py-2.5";
        const at = previewable.findIndex((p) => p.id === a.id);
        if (at >= 0) {
          return (
            <span key={a.id} data-attachment={a.id} className="flex max-w-full items-stretch rounded-control border border-line">
              <button type="button" onClick={() => setOpen(at)} aria-label={t("read.openPreview", { name })} className="flex min-w-0 items-center gap-3 rounded-l-control px-3.5 py-2.5 hover:bg-hover">
                {body}
              </button>
              {a.downloadUrl && (
                <Tooltip label={t("read.download", { name })}>
                  <a href={a.downloadUrl} download={a.filename ?? true} aria-label={t("read.download", { name })} className="grid w-11 shrink-0 place-items-center rounded-r-control border-l border-line hover:bg-hover">
                    <Icon name="download" size={18} />
                  </a>
                </Tooltip>
              )}
            </span>
          );
        }
        // Signed 1 h URLs from the api (TASK-031-3); null when the server cannot sign right now.
        return a.downloadUrl ? (
          <a key={a.id} data-attachment={a.id} href={a.downloadUrl} download={a.filename ?? true} title={t("read.download", { name })} className={`${chip} hover:bg-hover`}>
            {body}
            <Icon name="download" size={18} />
          </a>
        ) : (
          <div key={a.id} data-attachment={a.id} title={t("read.downloadUnavailable")} aria-disabled="true" className={`${chip} opacity-70`}>
            {body}
          </div>
        );
      })}
      {open !== null && previewable.length > 0 && <AttachmentPreview items={previewable} start={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** Plain-text mail as paragraphs (blank lines), single line breaks kept. */
function TextBody({ text }: { text: string }) {
  const paragraphs = text.replace(/\r\n/g, "\n").split(/\n\s*\n+/).filter((p) => p.trim());
  return (
    <div className="max-w-[29em] font-ui text-[17px] leading-[1.6] [overflow-wrap:anywhere]">
      {paragraphs.map((p, i) => (
        <p key={i} className="mb-[0.8em] whitespace-pre-line last:mb-0">
          {p}
        </p>
      ))}
    </div>
  );
}

function Body({ meta, original, onColours, subject }: { meta: MessageMeta; original: boolean; onColours: (own: boolean) => void; subject: string | null }) {
  const { t } = useT();
  const quoteId = useId();
  // Quoted history (TASK-068): hidden behind "⋯" as in Gmail, the thread shows those messages already. Only a quote
  // that ends the message, never text after it; a forward keeps its forwarded part.
  const [quoteShown, setQuoteShown] = useState(false);
  const api = useApi();
  // The user's own copy (it sits in this mailbox's Sent or Drafts folder: `ownCopy`, decided by the API from the location)
  // shows its remote images at once: it is their own content, no tracking concern (ADR-028 amendment, TASK-050). Never
  // by the From header, which anyone can forge: received mail, spoofed own From included, stays blocked until "Prikaži slike".
  const [images, setImages] = useState<"blocked" | "shown">(meta.ownCopy ? "shown" : "blocked");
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
  const data = body.data;
  const fetched = data?.state === "fetched" ? data : null;
  const forward = isForwardSubject(subject);
  const split = useMemo(
    () => (!fetched ? null : fetched.html ? splitQuotedHtml(fetched.html, { forward }) : splitQuotedText(fetched.text ?? "", { forward })),
    [fetched, forward],
  );
  if (body.isPending) return <p className="text-muted">{t("read.loading")}</p>;
  const tries = queryClient.getQueryState(["body", meta.id, images])?.dataUpdateCount ?? 0;
  const gaveUp = data?.state === "pending" && tries >= MAX_PENDING_TRIES;
  if (body.isError || !data || data.state === "failed" || gaveUp) return <p role="alert" className="text-danger">{t("read.bodyFailed")}</p>;
  if (data.state === "pending") return <p className="text-muted">{t("read.bodyPending")}</p>;
  const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
  return (
    <>
      {data.remoteImages > 0 && images === "blocked" && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-line bg-notice px-3.5 py-3 text-sm">
          <Icon name="image" size={18} />
          {/* The action right after its sentence, also on a very wide pane (TASK-016f). */}
          <span>{t("read.images.blocked")}</span>
          <button type="button" onClick={() => setImages("shown")} className="font-bold underline underline-offset-4">
            {t("read.images.show")}
          </button>
        </div>
      )}
      <div id={quoteId}>
        {data.html ? (
          <MailFrame html={split && !quoteShown ? split.head : data.html} title={t("read.frameTitle", { name })} original={original} onColours={onColours} />
        ) : (
          <TextBody text={split && !quoteShown ? split.head : (data.text ?? "")} />
        )}
      </div>
      {split && <QuoteToggle expanded={quoteShown} onToggle={() => setQuoteShown((v) => !v)} controls={quoteId} />}
      {data.truncated && <p className="mt-3 text-sm text-muted">{t("read.truncated")}</p>}
    </>
  );
}

type ThreadInfo = { subject: string | null; mailboxId: string };

/**
 * Reply, reply all (TASK-018e): the docked composer opens like a new message, with recipients, subject and the quoted
 * body. Forward (TASK-018d): the api makes the draft (forwarded part, copies of the attachments) and it opens the same way.
 * All three act on `meta`, the message they are asked on (TASK-016g): recipients, quote, threading and the forwarded
 * message are its own, not the latest one's.
 */
function useMessageActions(meta: MessageMeta, thread: ThreadInfo) {
  const { t, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const open = useOpenCompose();
  const [busy, setBusy] = useState(false);
  const own = (queryClient.getQueryData<Mailbox[]>(["mailboxes"]) ?? []).map((m) => m.address.toLowerCase());
  // Who a reply all would add: for one's own message its Cc (the To is the reply's), else everyone but oneself and the sender.
  const others = (meta.isSelf ? meta.cc : [...meta.to, ...meta.cc]).filter((a) => !own.includes(a.address.toLowerCase()) && a.address.toLowerCase() !== meta.from?.address.toLowerCase());
  const toast = useToast((s) => s.show);
  /** One key until a forward succeeds: a retry after a lost answer gets the same draft back, not a second one. */
  const forwardKey = useRef<string | null>(null);
  const forward = async () => {
    setBusy(true);
    forwardKey.current ??= crypto.randomUUID();
    try {
      const draft = await api.forwardMessage(meta.id, Intl.DateTimeFormat().resolvedOptions().timeZone, forwardKey.current);
      forwardKey.current = null;
      queryClient.setQueryData(["draft", draft.id], draft);
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
      open({ draftId: draft.id, fresh: true });
    } catch (error) {
      const bodyPending = error instanceof ApiError && error.status === 409 && error.details.some((d) => d.issue === "body_pending");
      if (bodyPending) forwardKey.current = null; // a new request once the body is in
      toast({ message: t(bodyPending ? "compose.forwardBodyPending" : "compose.forwardFailed"), error: true });
    } finally {
      setBusy(false);
    }
  };
  const start = async (kind: ReplyKind) => {
    setBusy(true);
    // Usually cached (the card shows it); a body that cannot be read leaves the quote empty, not the reply.
    const body = await queryClient
      .fetchQuery({ queryKey: ["body", meta.id, "blocked"], queryFn: () => api.messageBody(meta.id, "blocked") })
      .catch(() => null);
    setBusy(false);
    const name = meta.from?.name ?? meta.from?.address ?? t("read.noSender");
    const header = t("compose.quoteHeader", { name, date: fullDate(meta.sentAt ?? meta.receivedAt, locale) });
    open({ init: replyInit(kind, meta, thread, own, { header, body: body?.state === "fetched" ? body : null })});
  };
  return { busy, start, forward, canReplyAll: others.length > 0 };
}

type Actions = ReturnType<typeof useMessageActions>;

/** The reply buttons under the latest message. */
function ReplyBar({ actions }: { actions: Actions }) {
  const { t } = useT();
  const { busy, start, forward, canReplyAll } = actions;
  const button = "flex min-h-10 items-center gap-2 rounded-control border border-field px-3.5 font-semibold hover:bg-hover disabled:opacity-60";
  return (
    <div className="mt-6 flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={() => void start("reply")} className={button}>
        <Icon name="reply" size={18} />
        {t("compose.reply")}
      </button>
      {canReplyAll && (
        <button type="button" disabled={busy} onClick={() => void start("replyAll")} className={button}>
          <Icon name="replyAll" size={18} />
          {t("compose.replyAll")}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => void forward()} className={button}>
        <Icon name="forward" size={18} />
        {t("compose.forward")}
      </button>
    </div>
  );
}

const iconButton = "grid size-9 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink disabled:opacity-60 aria-expanded:bg-selected aria-expanded:text-ink max-md:size-11";

/**
 * On the header row of an open message (TASK-016g): reply, and "⋮" with reply all and forward, both acting on this
 * message. A disclosure like the mailbox options (not an ARIA menu); on a phone the panel is a sheet at the bottom of
 * the screen. Escape, a click outside or focus leaving closes it; Escape returns focus to the button.
 */
function MessageActions({ actions, name, ruleFrom }: { actions: Actions; name: string; ruleFrom: { from: string; mailboxId: string } | null }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>("[data-sheet] button")?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const run = (go: () => Promise<void>) => {
    setOpen(false);
    button.current?.focus();
    void go();
  };
  const item = "flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left font-semibold text-ink hover:bg-hover disabled:opacity-60 md:min-h-10";
  return (
    <div
      ref={wrap}
      className="relative flex shrink-0 items-center"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        e.preventDefault(); // the list's Escape (close the conversation on a phone) must not also fire
        setOpen(false);
        button.current?.focus();
      }}
      onBlur={(e) => open && !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(false)}
    >
      <Tooltip label={t("compose.reply")}>
        <button type="button" aria-label={t("read.replyTo", { name })} disabled={actions.busy} onClick={() => void actions.start("reply")} className={iconButton}>
          <Icon name="reply" size={18} />
        </button>
      </Tooltip>
      <Tooltip label={t("read.actionsTitle")}>
        <button
          ref={button}
          type="button"
          aria-label={t("read.moreActions", { name })}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
          className={iconButton}
        >
          <Icon name="more" size={18} />
        </button>
      </Tooltip>
      {open && (
        <>
          <div aria-hidden className="fixed inset-0 z-30 bg-black/30 md:hidden" />
          <div
            id={panelId}
            data-sheet
            role="group"
            aria-label={t("read.actionsTitle")}
            className="fixed inset-x-0 bottom-0 z-40 rounded-t-[8px] border-t border-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_8px_28px_rgb(30_28_23/0.22)] dark:shadow-[0_8px_28px_rgb(0_0_0/0.6)] md:absolute md:inset-x-auto md:top-full md:right-0 md:bottom-auto md:mt-1 md:w-60 md:rounded-control md:border"
          >
            {actions.canReplyAll && (
              <button type="button" disabled={actions.busy} onClick={() => run(() => actions.start("replyAll"))} className={item}>
                <Icon name="replyAll" size={18} />
                {t("compose.replyAll")}
              </button>
            )}
            <button type="button" disabled={actions.busy} onClick={() => run(actions.forward)} className={item}>
              <Icon name="forward" size={18} />
              {t("compose.forward")}
            </button>
            {ruleFrom && (
              <button
                type="button"
                data-testid="rule-from-message"
                onClick={() => {
                  setOpen(false);
                  // TASK-060: Settings → Pravila opens with a new rule for this sender (in this mailbox).
                  useRulePrefill.getState().set(ruleFrom);
                  useSettings.getState().show("rules");
                }}
                className={item}
              >
                <Icon name="filter" size={18} />
                {t("read.ruleFromMessage")}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * `expanded` is the thread view's state (it decides once which messages open, so marking read does not fold them, and
 * "Razširi vse" / "Strni vse" act on all of them); `onToggle` expands or collapses this one: a click on an open message's
 * header (not on its links and buttons) or Enter/Space on its sender button collapses it back to one line (TASK-051).
 * Every open message has its own reply, reply all and forward (TASK-016g); `last` (the latest one that is not a
 * draft) also gets the reply buttons under its body.
 */
export function MessageCard({
  meta,
  expanded,
  onToggle,
  thread,
  last = false,
  collapsible = true,
  mailboxAddress,
}: {
  meta: MessageMeta;
  expanded: boolean;
  onToggle: (expand: boolean) => void;
  thread: ThreadInfo;
  last?: boolean;
  /** false in a conversation of one message: it has nothing to fold away to (TASK-057). */
  collapsible?: boolean;
  /** The mailbox the conversation is in, shown under "Podrobnosti". */
  mailboxAddress?: string | undefined;
}) {
  const { t, locale } = useT();
  const openCompose = useOpenCompose();
  const nameId = useId();
  const detailsId = useId();
  const [details, setDetails] = useState(false);
  const who = (a: { name: string | null; address: string }) => a.name ?? a.address;
  const sender = meta.isSelf ? t("read.me") : meta.from ? who(meta.from) : t("read.noSender");
  const when = meta.sentAt ?? meta.receivedAt;
  /** Toggles, and keeps keyboard focus on the message's toggle (the one-line button or the sender button replaces it). */
  const toggle = (expand: boolean, focus: boolean) => {
    onToggle(expand);
    if (!focus) return;
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(meta.id)}"]`);
      (el?.matches("button") ? el : el?.querySelector<HTMLElement>("button[data-toggle]"))?.focus({ preventScroll: true });
    });
  };
  const actions = useMessageActions(meta, thread);
  // TASK-016c: mail with its own colours is adapted to the dark theme; the reader can ask for the original colours per
  // message, remembered per sender (best effort).
  const theme = useAppTheme();
  const [coloured, setColoured] = useState(false);
  const [original, setOriginal] = useState(() => prefersOriginal(meta.from?.address));
  const onColours = useCallback((own: boolean) => setColoured(own), []);
  const toggleColours = () => {
    setOriginal(!original);
    rememberOriginal(meta.from?.address, !original);
  };

  if (!expanded && collapsible)
    return (
      <button
        type="button"
        data-message-id={meta.id}
        aria-expanded={false}
        onClick={(e) => toggle(true, e.detail === 0)}
        className="flex w-full items-baseline gap-3 border-b border-line py-3.5 text-left hover:bg-hover"
      >
        <span className={`shrink-0 ${meta.seen ? "font-semibold" : "font-bold"}`}>{sender}</span>
        {meta.draft && <DraftBadge className="self-center" />}
        <span className="min-w-0 flex-1 truncate text-muted">{meta.snippet}</span>
        <time dateTime={when} className="shrink-0 text-sm text-muted">{fullDate(when, locale)}</time>
      </button>
    );

  const people = [...meta.to, ...meta.cc];
  const newMessage = (a: { name: string | null; address: string }) => () => openCompose({ init: { to: [{ name: a.name, address: a.address, valid: true }] } });
  const person = (a: { name: string | null; address: string }, label?: string) => (
    <PersonPopover
      name={a.name}
      address={a.address}
      actions={[{ key: "new", label: t("person.newMessage"), icon: "compose", run: newMessage(a) }]}
    >
      {label}
    </PersonPopover>
  );
  const list = (items: { name: string | null; address: string }[]) =>
    items.map((a, i) => (
      <span key={`${a.address}-${i}`}>
        {i > 0 && ", "}
        {person(a)}
      </span>
    ));
  const detailRows: [string, string, ReactNode][] = [
    [t("read.detailsFrom"), "from", meta.from ? <Full a={meta.from} /> : t("read.noSender")],
    [t("read.detailsTo"), "to", meta.to.map((a, i) => <Full key={i} a={a} />)],
    [t("read.detailsCc"), "cc", meta.cc.map((a, i) => <Full key={i} a={a} />)],
    // The api returns Bcc only on the user's own copies (sent, draft), so a received message never shows the row.
    [t("read.detailsBcc"), "bcc", meta.bcc.map((a, i) => <Full key={i} a={a} />)],
    [t("read.detailsDate"), "date", <time key="d" dateTime={when}>{longDate(when, locale)}</time>],
    [t("read.detailsSubject"), "subject", thread.subject?.trim() || t("list.noSubject")],
    [t("read.detailsMailbox"), "mailbox", mailboxAddress ?? null],
  ];
  return (
    <article aria-labelledby={nameId} data-message-id={meta.id} className="border-b border-line py-5 last:border-b-0">
      <header
        className={`mb-4 flex items-start gap-3 ${collapsible ? "cursor-pointer" : ""}`}
        // Only the header's empty space folds the message (TASK-057): names, addresses, the details toggle, links and
        // buttons keep their own jobs, and so does a drag that selects text. A conversation of one message never folds.
        onClick={(e) => {
          if (!collapsible || (e.target as HTMLElement).closest("a, button, input, select, textarea, [data-keep]")) return;
          if (window.getSelection()?.toString()) return;
          toggle(false, false);
        }}
      >
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-control bg-chip font-bold text-chip-ink">
          {initials(sender)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-3">
            <h3 id={nameId} className="min-w-0 flex-1 truncate font-semibold">
              {meta.from ? (
                <PersonPopover
                  name={meta.from.name}
                  address={meta.from.address}
                  actions={[{ key: "new", label: t("person.newMessage"), icon: "compose", run: newMessage(meta.from) }]}
                  className="max-w-full truncate font-semibold"
                >
                  {sender}
                </PersonPopover>
              ) : (
                sender
              )}
            </h3>
            {meta.draft && <DraftBadge className="self-center" />}
            {/* Wide: "ned., 29. nov., 09:12 (pred 1 dnevom)" as Gmail shows it; a phone keeps the short date. */}
            <time dateTime={when} className="shrink-0 text-[13px] text-muted">
              <span className="md:hidden">{fullDate(when, locale)}</span>
              <span className="max-md:hidden">
                {messageDate(when, locale, Date.now())} ({ago(when, locale, Date.now())})
              </span>
            </time>
            {!meta.draft && <MessageActions actions={actions} name={sender} ruleFrom={!meta.isSelf && meta.from ? { from: meta.from.address, mailboxId: thread.mailboxId } : null} />}
            {coloured && theme === "dark" && (
              <Tooltip label={t("read.colours.original")}>
              <button
                type="button"
                aria-pressed={original}
                aria-label={t("read.colours.original")}
                onClick={toggleColours}
                className="-my-2 grid size-9 shrink-0 place-items-center self-center rounded-control text-muted hover:bg-hover hover:text-ink aria-pressed:bg-selected aria-pressed:text-ink max-md:size-11"
              >
                <Icon name={original ? "moon" : "sun"} size={18} />
              </button>
              </Tooltip>
            )}
            {collapsible && (
              <Tooltip label={t("read.collapseMessage", { name: sender })}>
                <button
                  type="button"
                  data-toggle
                  aria-expanded
                  aria-label={t("read.collapseMessage", { name: sender })}
                  onClick={(e) => toggle(false, e.detail === 0)}
                  className={`${iconButton} -my-2 self-center max-md:size-9!`}
                >
                  <Icon name="minimize" size={18} />
                </button>
              </Tooltip>
            )}
          </div>
          <div className="flex items-baseline gap-1 text-sm text-muted">
            <p data-keep className="min-w-0 truncate">
              {meta.from && !meta.isSelf && <span>{meta.from.address}</span>}
              {meta.from && !meta.isSelf && people.length > 0 && <span aria-hidden> · </span>}
              {people.length > 0 && (
                <>
                  <span>{t("read.toLabel")} </span>
                  {list(people)}
                </>
              )}
            </p>
            {!meta.draft && <UnsubscribeButton meta={meta} name={sender} />}
            <button
              type="button"
              aria-expanded={details}
              aria-controls={detailsId}
              aria-label={t(details ? "read.hideDetails" : "read.details")}
              onClick={() => setDetails(!details)}
              className="-my-1 grid size-7 shrink-0 place-items-center self-center rounded-control hover:bg-hover hover:text-ink max-md:size-9"
            >
              <span className={`grid transition-transform ${details ? "rotate-180" : ""}`}>
                <Icon name="chevron" size={16} />
              </span>
            </button>
          </div>
        </div>
      </header>
      {details && (
        <dl id={detailsId} data-details className="mb-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-control border border-line bg-hover/40 px-3.5 py-3 text-sm md:ml-[52px]">
          {detailRows
            .filter(([, , v]) => (Array.isArray(v) ? v.length > 0 : v !== null))
            .map(([label, key, value]) => (
              <div key={key} data-detail={key} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="min-w-0 break-words select-text">
                  {Array.isArray(value) ? value.map((v, i) => <span key={i} className="block">{v}</span>) : value}
                </dd>
              </div>
            ))}
        </dl>
      )}
      {meta.draft && (
        <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    {meta.draftId && (
            <button type="button" onClick={() => openCompose({ draftId: meta.draftId! })} className="font-bold underline underline-offset-4">
              {t("compose.editDraft")}
            </button>
          )}
        </p>
      )}
      {!meta.draft && hasCalendarPart(meta.attachments) && <InvitationCard meta={meta} />}
      <Body meta={meta} original={original} onColours={onColours} subject={thread.subject} />
      <Attachments items={meta.attachments} />
      {last && <ReplyBar actions={actions} />}
    </article>
  );
}
