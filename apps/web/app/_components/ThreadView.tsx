"use client";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { isUnauthenticated, staysInSearch, staysInView, type ThreadAction, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { quickMove, useThreadAction } from "../_lib/thread-actions";
import { Icon, type IconName } from "./Icon";
import { MessageCard } from "./MessageCard";
import { MailboxMarker } from "./MailboxMarker";
import { Tooltip } from "./Tooltip";
import { useMailboxes } from "../_lib/use-mailboxes";
import { InlineComposers } from "./Composer";
import { useCompose } from "../_lib/compose-store";
import { useListOrder } from "../_lib/open-next";
import type { OnRemove } from "./MailShell";
import { SEARCH_LIST, TRASH_ARIA, TRASH_KEY } from "./ThreadList";

const ICON: Partial<Record<ThreadAction, IconName>> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "restore", notSpam: "inbox", markUnread: "read", star: "starred", unstar: "starred",
};

function ActionButton({ action, onClick }: { action: ThreadAction; onClick: () => void }) {
  const { t } = useT();
  const trash = action === "trash";
  // Labels as on the approved tile on wide screens; icons with the same accessible name and a tooltip below. Delete
  // names its key (TASK-021b), so its tooltip shows on wide screens too.
  return (
    <Tooltip label={t(`action.${action}`)} shortcut={trash ? TRASH_KEY : undefined} className={trash ? "" : "xl:hidden"}>
      <button
        type="button"
        onClick={onClick}
        aria-keyshortcuts={trash ? TRASH_ARIA : undefined}
        className="flex min-h-10 items-center gap-2 rounded-control px-2.5 text-muted hover:bg-hover hover:text-ink"
      >
        <Icon name={ICON[action] ?? "archive"} size={19} />
        <span className="max-xl:sr-only">{t(`action.${action}`)}</span>
      </button>
    </Tooltip>
  );
}

/**
 * The open conversation: actions, subject, messages (the latest and unread ones open, older read ones collapsed). An
 * action that takes it out of the list hands over to the shell (`onRemove`: the next thread, TASK-035-1). Opened from
 * search results (`searching`), its actions are the results' (the Inbox's, ADR-043), as on their rows.
 */
export function ThreadView({ id, view, onClose, onRemove = () => false, searching = false }: { id: string; view: View; onClose: () => void; onRemove?: OnRemove; searching?: boolean }) {
  const { t, tn } = useT();
  const api = useApi();
  const actionView: View = searching ? "inbox" : view;
  const act = useThreadAction(actionView, searching ? SEARCH_LIST : undefined);
  const stays = (a: ThreadAction) => (searching ? staysInSearch(a) : staysInView(view, a));
  const { list: mailboxes, byId } = useMailboxes();
  // Not while the shell moves away from it after an action (TASK-035-1): it may be gone on the server.
  const leaving = useListOrder((s) => s.leaving === id);
  const thread = useQuery({ queryKey: ["thread", id], queryFn: () => api.thread(id), retry: (n, e) => !isUnauthenticated(e) && n < 1, enabled: !leaving });
  const heading = useRef<HTMLHeadingElement>(null);
  // While a reply to this conversation is open under it, the reply buttons give way to it.
  const replying = useCompose((s) => s.windows.some((w) => w.inline === id));

  // Which messages open is decided once, from the state at opening: marking read must not fold them again.
  const openAtStart = useRef<Set<string> | null>(null);
  if (thread.data && !openAtStart.current) {
    const msgs = thread.data.messages;
    openAtStart.current = new Set(msgs.filter((m, i) => i === msgs.length - 1 || !m.seen).map((m) => m.id));
  }

  // Opening an unread conversation marks it read (silently: no toast, no undo).
  const unread = thread.data?.messages.some((m) => !m.seen) ?? false;
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    if (unread) actRef.current([id], "markRead", { undoable: false, silent: true });
  }, [id, unread]);

  // Focus the subject once it is there, so keyboard and screen-reader users land in the conversation.
  const loaded = thread.isSuccess;
  const failed = thread.isError;
  // Opened by an advance (the previous one left the list) or by the list's arrows, focus stays on its row in the list
  // (TASK-035-1, TASK-021b). A view that loads while the shell already moves on to another thread (arrows pressed
  // quickly) does not take focus either.
  useEffect(() => {
    if (!loaded && !failed) return;
    const order = useListOrder.getState();
    if (order.advanced === id) order.setAdvanced(null);
    else if (loaded && order.advanced === null) heading.current?.focus();
  }, [id, loaded, failed]);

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
  // With several mailboxes, say which one the conversation (and so the reply's sender) belongs to.
  const mailbox = mailboxes.length > 1 ? byId.get(d.mailboxId) : undefined;
  const replyTo = [...d.messages].reverse().find((m) => !m.draft)?.id;
  const flagged = d.messages.some((m) => m.flagged);
  const move = quickMove(actionView);
  const run = (a: ThreadAction) => {
    act([id], a);
    if (!stays(a)) {
      if (!onRemove([id])) onClose();
    } else if (a === "markUnread") onClose();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-line px-3 py-2 md:px-5">
        <button type="button" onClick={onClose} className="flex min-h-10 items-center gap-2 rounded-control px-2.5 font-semibold text-ink hover:bg-hover xl:hidden">
          <Icon name="back" size={18} />
          <span className="max-sm:sr-only">{t("read.back")}</span>
        </button>
        <ActionButton action={move} onClick={() => run(move)} />
        {actionView !== "trash" && <ActionButton action="trash" onClick={() => run("trash")} />}
        <span className="flex-1" />
        <ActionButton action="markUnread" onClick={() => run("markUnread")} />
        <ActionButton action={flagged ? "unstar" : "star"} onClick={() => run(flagged ? "unstar" : "star")} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-28 md:px-10 md:pb-0">
        {/* h2: the list title is the page's h1 (both are visible on wide screens). */}
        <h2 ref={heading} tabIndex={-1} className="font-read text-[26px] leading-tight font-semibold outline-none md:text-[28px]">
          {d.subject?.trim() || t("list.noSubject")}
        </h2>
        <p className="mt-1.5 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>{tn("read.messages", d.messages.length)}</span>
          {mailbox && (
            <span className="flex min-w-0 items-center gap-1.5">
              <MailboxMarker marker={mailbox.marker} className="size-2" />
              <span className="truncate">{t("read.inMailbox", { address: mailbox.address })}</span>
            </span>
          )}
        </p>
        {d.messages.map((m) => (
          <MessageCard
            key={m.id}
            meta={m}
            open={(openAtStart.current?.has(m.id) ?? false) || m.id === replyTo}
            {...(m.id === replyTo && !replying ? { thread: { subject: d.subject, mailboxId: d.mailboxId } } : {})}
          />
        ))}
        <InlineComposers threadId={id} />
        {/* Bottom space as an element, not padding: a sticky send row then sits on the pane's real edge. */}
        <div aria-hidden className="hidden h-10 md:block" />
      </div>
    </div>
  );
}
