"use client";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { isUnauthenticated, staysInView, type ThreadAction, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { quickMove, useThreadAction } from "../_lib/thread-actions";
import { Icon, type IconName } from "./Icon";
import { MessageCard } from "./MessageCard";

const ICON: Partial<Record<ThreadAction, IconName>> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "restore", notSpam: "inbox", markUnread: "read", star: "starred", unstar: "starred",
};

/** The open conversation: toolbar, subject, messages (read ones collapsed, the latest and unread ones open). */
export function ThreadView({ id, view, onClose }: { id: string; view: View; onClose: () => void }) {
  const { t, tn } = useT();
  const api = useApi();
  const act = useThreadAction(view);
  const thread = useQuery({ queryKey: ["thread", id], queryFn: () => api.thread(id), retry: (n, e) => !isUnauthenticated(e) && n < 1 });
  const heading = useRef<HTMLHeadingElement>(null);

  // Opening an unread conversation marks it read (silently: no toast; undo would be odd here).
  const unread = thread.data?.messages.some((m) => !m.seen) ?? false;
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    if (unread) actRef.current([id], "markRead", { undoable: false, silent: true });
  }, [id, unread]);
  useEffect(() => heading.current?.focus(), [id]);

  if (thread.isPending) return <p className="p-8 text-muted">{t("read.loading")}</p>;
  if (thread.isError)
    return (
      <div role="alert" className="p-8">
        <p className="text-danger">{t("read.notFound")}</p>
        <button type="button" onClick={onClose} className="mt-2 font-semibold underline underline-offset-4">
          {t("read.back")}
        </button>
      </div>
    );

  const d = thread.data;
  const flagged = d.messages.some((m) => m.flagged);
  const actions: ThreadAction[] = [quickMove(view), view === "trash" ? "markUnread" : "trash", "markUnread", flagged ? "unstar" : "star"].filter(
    (a, i, all) => all.indexOf(a) === i,
  ) as ThreadAction[];
  const last = d.messages.length - 1;
  const run = (a: ThreadAction) => {
    act([id], a);
    if (!staysInView(view, a) || a === "markUnread") onClose();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="toolbar" aria-label={t("list.actions")} className="flex items-center gap-1 border-b border-line px-3 py-2 text-muted md:px-5">
        <button type="button" onClick={onClose} className="flex min-h-10 items-center gap-2 rounded-control px-2.5 font-semibold text-ink hover:bg-hover xl:hidden">
          <Icon name="back" size={18} />
          <span className="max-sm:sr-only">{t("read.back")}</span>
        </button>
        <span className="flex-1" />
        {actions.map((a) => (
          <button key={a} type="button" title={t(`action.${a}`)} aria-label={t(`action.${a}`)} onClick={() => run(a)} className="grid size-10 place-items-center rounded-control hover:bg-hover hover:text-ink">
            <Icon name={ICON[a] ?? "archive"} size={19} />
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-28 md:px-10 md:pb-10">
        <h1 ref={heading} tabIndex={-1} className="font-read text-[26px] leading-tight font-semibold outline-none md:text-[28px]">
          {d.subject?.trim() || t("list.noSubject")}
        </h1>
        <p className="mt-1.5 mb-2 text-sm text-muted">{tn("read.messages", d.messages.length)}</p>
        {d.messages.map((m, i) => (
          <MessageCard key={m.id} meta={m} open={i === last || !m.seen} />
        ))}
      </div>
    </div>
  );
}
