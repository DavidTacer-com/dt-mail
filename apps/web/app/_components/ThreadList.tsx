"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { listDate } from "@dt-mail/core";
import type { ThreadAction, ThreadSummary, View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { actionsFor, useThreadAction } from "../_lib/thread-actions";
import { Icon, type IconName } from "./Icon";

const ACTION_ICON: Record<ThreadAction, IconName> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "restore", markRead: "opened",
  markUnread: "read", star: "starred", unstar: "starred", spam: "junk", notSpam: "inbox",
};

function sender(th: ThreadSummary): string {
  const names = th.participants.map((p) => p.name ?? p.address);
  return names.join(", ") || "—";
}

function Row({ th, selected, onToggle, view }: { th: ThreadSummary; selected: boolean; onToggle: () => void; view: View }) {
  const { t, locale } = useT();
  const act = useThreadAction(view);
  const unread = th.unreadCount > 0;
  const quick: ThreadAction[] = [view === "archive" ? "moveToInbox" : view === "trash" ? "untrash" : "archive", unread ? "markRead" : "markUnread"];
  return (
    <li
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-thread-id={th.id}
      className="group relative grid grid-cols-[20px_10px_1fr_auto] items-start gap-x-3 border-t border-line px-4 py-3 hover:bg-hover data-selected:bg-selected data-selected:shadow-[inset_3px_0_0_var(--dt-color-ink)] md:px-5"
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={onToggle}
        aria-label={`${t("list.select")}: ${th.subject}`}
        className="mt-1 size-4 accent-[var(--dt-color-ink)]"
      />
      <span
        aria-label={unread ? t("list.unreadMark") : undefined}
        role={unread ? "img" : undefined}
        className={`mt-1.5 size-2.5 ${unread ? "bg-brand outline outline-1 outline-ink dark:outline-0" : ""}`}
      />
      <div className="min-w-0">
        <p className={`truncate ${unread ? "font-bold" : ""}`}>
          {sender(th)}
          {th.messageCount > 1 && <span className="ml-1.5 text-sm font-normal text-muted">{th.messageCount}</span>}
        </p>
        <p className={`truncate ${unread ? "font-bold" : ""}`}>{th.subject}</p>
        <p className="truncate text-[15px] text-muted">{th.snippet}</p>
      </div>
      <div className="flex flex-col items-end gap-1.5">
        <time dateTime={th.lastMessageAt} className={`text-[13px] tabular-nums whitespace-nowrap ${unread ? "font-bold text-ink" : "text-muted"}`}>
          {listDate(th.lastMessageAt, new Date(), locale)}
        </time>
        <span className="flex gap-1.5 text-muted">
          {th.flagged && <Icon name="starred" size={16} label={t("list.starred")} />}
          {th.hasAttachments && <Icon name="clip" size={16} label={t("list.attachment")} />}
        </span>
      </div>
      {/* Quick actions on hover or keyboard focus (desktop); phones use selection and the bar. */}
      <div className="absolute top-2 right-3 hidden gap-1 rounded-control bg-hover p-1 group-focus-within:flex group-hover:flex max-md:!hidden">
        {quick.map((a) => (
          <button key={a} type="button" title={t(`action.${a}`)} aria-label={`${t(`action.${a}`)}: ${th.subject}`} onClick={() => act([th.id], a)} className="grid size-8 place-items-center rounded-[4px] hover:bg-selected">
            <Icon name={ACTION_ICON[a]} size={18} />
          </button>
        ))}
      </div>
    </li>
  );
}

function BulkBar({ view, items, selected, setSelected }: { view: View; items: ThreadSummary[]; selected: Set<string>; setSelected: (s: Set<string>) => void }) {
  const { t, tn } = useT();
  const act = useThreadAction(view);
  const chosen = items.filter((th) => selected.has(th.id));
  const all = chosen.length === items.length;
  const actions = actionsFor(view, chosen.some((th) => th.unreadCount > 0), chosen.every((th) => th.flagged));
  return (
    <div role="toolbar" aria-label={t("list.actions")} className="flex flex-wrap items-center gap-1 border-t border-line bg-surface px-4 py-2 md:px-5">
      <input
        type="checkbox"
        checked={all}
        ref={(el) => {
          if (el) el.indeterminate = !all && chosen.length > 0;
        }}
        onChange={() => setSelected(all ? new Set() : new Set(items.map((th) => th.id)))}
        aria-label={t("list.selectAll")}
        className="mr-2 size-4 accent-[var(--dt-color-ink)]"
      />
      <span className="mr-auto text-sm font-semibold" aria-live="polite">
        {tn("list.selected", chosen.length)}
      </span>
      {actions.map((a) => (
        <button
          key={a}
          type="button"
          title={t(`action.${a}`)}
          onClick={() => {
            act([...selected], a);
            setSelected(new Set());
          }}
          className="flex min-h-10 items-center gap-2 rounded-control px-2.5 text-sm font-semibold hover:bg-hover"
        >
          <Icon name={ACTION_ICON[a]} size={18} />
          <span className="max-xl:sr-only">{t(`action.${a}`)}</span>
        </button>
      ))}
      <button type="button" aria-label={t("list.clearSelection")} title={t("list.clearSelection")} onClick={() => setSelected(new Set())} className="grid size-10 place-items-center rounded-control hover:bg-hover">
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

export function ThreadList({ view, mailboxId }: { view: View; mailboxId: string | undefined }) {
  const { t } = useT();
  const api = useApi();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const query = useInfiniteQuery({
    queryKey: ["threads", view, mailboxId ?? "all"],
    queryFn: ({ pageParam }) => api.threads({ view, mailboxId, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);

  // Selection only keeps threads that are still listed (e.g. after an action removed them).
  const visible = useMemo(() => new Set(items.map((th) => th.id)), [items]);
  const current = useMemo(() => new Set([...selected].filter((id) => visible.has(id))), [selected, visible]);

  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (query.isPending) return <p className="border-t border-line px-5 py-6 text-muted">{t("list.loading")}</p>;
  if (query.isError)
    return (
      <div role="alert" className="border-t border-line px-5 py-6">
        <p className="text-danger">{t("shell.loadError")}</p>
        <button type="button" className="mt-2 font-semibold underline underline-offset-4" onClick={() => void query.refetch()}>
          {t("shell.retry")}
        </button>
      </div>
    );
  if (!items.length) return <p className="border-t border-line px-5 py-10 text-center text-muted">{t("list.empty")}</p>;

  const toggle = (id: string) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-28 md:pb-6">
      {current.size > 0 && <BulkBar view={view} items={items} selected={current} setSelected={setSelected} />}
      <ul aria-label={t(`view.${view}`)} className="border-b border-line">
        {items.map((th) => (
          <Row key={th.id} th={th} view={view} selected={current.has(th.id)} onToggle={() => toggle(th.id)} />
        ))}
      </ul>
      <div ref={sentinel} />
      {hasNextPage && (
        <div className="flex justify-center p-4">
          <button type="button" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()} className="min-h-10 rounded-control px-4 font-semibold underline underline-offset-4 disabled:opacity-60">
            {isFetchingNextPage ? t("list.loading") : t("list.loadMore")}
          </button>
        </div>
      )}
    </div>
  );
}
