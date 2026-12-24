"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, isFinal, isUnauthenticated, staysInView, type ThreadAction, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { deleteAction, quickMove, SPAM_ARIA, SPAM_KEY, spamAction, useThreadAction } from "../_lib/thread-actions";
import { Icon, type IconName } from "./Icon";
import { MessageCard } from "./MessageCard";
import { MailboxMarker } from "./MailboxMarker";
import { Tooltip } from "./Tooltip";
import { SummaryPanel } from "./SummaryPanel";
import { useAiReady } from "../_lib/use-ai";
import { useMailboxes } from "../_lib/use-mailboxes";
import { closeFocus, useListOrder } from "../_lib/open-next";
import { mayMarkRead, unreadShown, usePageVisible } from "../_lib/mark-read";
import { useSends } from "../_lib/send";
import type { OnRemove } from "./MailShell";
import { canMoveToFolder, MoveButton, searchActions, TRASH_ARIA, TRASH_KEY, useConfirmFinal } from "./ThreadList";
import { canSnooze, snoozeTime, staysAfterSnooze, useSnooze, useSnoozePicker } from "../_lib/snooze";

const ICON: Partial<Record<ThreadAction, IconName>> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "restore", spam: "junk", notSpam: "inbox", markUnread: "read", star: "starred", unstar: "starred",
  discardDrafts: "trash",
};

/**
 * `pressed`: a state toggle (the star, TASK-049). It says its state on its own, also as an icon only: aria-pressed, the
 * filled icon in the list's star colour, and the label of what a click does ("Odstrani zvezdico" while starred).
 */
function ActionButton({ action, onClick, pressed, low = false }: { action: ThreadAction; onClick: () => void; pressed?: boolean; /** Lower priority: its label goes first when the toolbar is too narrow (TASK-049b). */ low?: boolean }) {
  const { t } = useT();
  const trash = action === "trash" || action === "discardDrafts";
  const spam = action === "spam" || action === "notSpam";
  // The label fits or goes by the toolbar's own width (container query, TASK-049b), never by the window's: low-priority
  // buttons lose it first. The tooltip names the action either way; Delete also names its key (TASK-021b).
  return (
    <Tooltip label={t(`action.${action}`)} shortcut={trash ? TRASH_KEY : spam ? SPAM_KEY : undefined}>
      <button
        type="button"
        onClick={onClick}
        aria-keyshortcuts={trash ? TRASH_ARIA : spam ? SPAM_ARIA : undefined}
        aria-pressed={pressed}
        data-toolbar-action={action}
        className="flex min-h-10 shrink-0 items-center justify-start gap-2 rounded-control px-2.5 whitespace-nowrap text-muted hover:bg-hover hover:text-ink"
      >
        <span className={`flex ${pressed ? "text-star" : ""}`} data-toolbar-icon>
          <Icon name={ICON[action] ?? "archive"} size={19} filled={pressed === true} />
        </span>
        <span className={low ? "@max-[780px]:sr-only" : "@max-[520px]:sr-only"}>{t(`action.${action}`)}</span>
      </button>
    </Tooltip>
  );
}

/**
 * The open conversation: actions, subject, messages (the latest and unread ones open, older read ones collapsed). An
 * action that takes it out of the list hands over to the shell (`onRemove`: the next thread, TASK-035-1). Opened from
 * search results (`searching`), its actions are the results', as on their rows: the view's for a search in it
 * (TASK-080), the Inbox's for a search of every folder (`searchAll`, ADR-043).
 */
export function ThreadView({ id, messageId, view, onClose, onRemove = () => false, searching = false, searchAll = false }: { id: string; /** One message of the conversation (a sub-row of the list, TASK-051): only it is shown, with a way to the whole. */ messageId?: string | undefined; view: View; onClose: () => void; onRemove?: OnRemove; searching?: boolean; searchAll?: boolean }) {
  const { t, tn, locale } = useT();
  const api = useApi();
  const results = useMemo(() => (searching ? searchActions(searchAll ? null : view) : null), [searching, searchAll, view]);
  const actionView: View = results?.view ?? view;
  const snooze = useSnooze(actionView);
  const askSnooze = useSnoozePicker((s) => s.ask);
  const act = useThreadAction(actionView, results?.list);
  const confirmFinal = useConfirmFinal();
  const stays = results?.stays ?? ((a: ThreadAction) => staysInView(view, a));
  const { list: mailboxes, byId } = useMailboxes();
  // Not while the shell moves away from it after an action (TASK-035-1): it may be gone on the server.
  const leaving = useListOrder((s) => s.leaving === id);
  const thread = useQuery({ queryKey: ["thread", id], queryFn: () => api.thread(id), retry: (n, e) => !isUnauthenticated(e) && n < 1, enabled: !leaving });
  const heading = useRef<HTMLHeadingElement>(null);
  // Which messages are open: decided once when the conversation arrives (the latest and unread ones, or the one asked for),
  // then by the reader: a message toggles by its header, "Razširi vse" / "Strni vse" act on all (TASK-051).
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  // "Prikaži cel pogovor" after opening one message: the whole conversation, scrolled to that message (state of this view,
  // which the shell remounts for another conversation or message).
  const [whole, setWhole] = useState(false);
  // The AI summary of this thread (TASK-028): the toolbar asks by bumping `nonce`; gone with another thread. A stored
  // summary (TASK-028b) shows when the thread opens, without asking the model; "Zapri" hides it until the thread is
  // opened again or "Povzetek" is pressed.
  const ai = useAiReady();
  const [summary, setSummary] = useState<{ id: string; nonce: number | null } | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const stored = useQuery({ queryKey: ["ai", "summary", id], queryFn: () => api.aiSummary(id), enabled: ai.known && !leaving, retry: false });
  const storedSummary = stored.data ?? null;
  // Another thread: what was asked or hidden belonged to the previous one (coming back never asks the model again).
  if (summary && summary.id !== id) setSummary(null);
  if (hidden !== null && hidden !== id) setHidden(null);
  const asked = summary?.id === id && ai.ready;
  const summaryShown = asked || (storedSummary !== null && hidden !== id);
  // "Povzetek": shows the stored summary, or asks for one; pressed again it hides the panel. A new summary over a stored
  // one is asked from the panel ("Ponovno ustvari", "Osveži povzetek").
  const toggleSummary = () => {
    if (summaryShown) {
      setSummary(null);
      setHidden(id);
    } else if (storedSummary) setHidden(null);
    else setSummary({ id, nonce: 0 });
  };

  // Which messages open is decided once, from the state at opening: marking read must not fold them again.
  const openAtStart = useRef<Set<string> | null>(null);
  if (thread.data && !openAtStart.current) {
    const msgs = thread.data.messages;
    openAtStart.current = new Set(msgs.filter((m, i) => i === msgs.length - 1 || !m.seen).map((m) => m.id));
  }

  // Opening a conversation marks read the unread messages it showed then (silently: no toast, no undo), and only those
  // (TASK-058, ADR-077): one message of it (TASK-051) marks only that message; mail that arrives while it stays open stays
  // unread. Not while the page is hidden; and a conversation the app opened by itself (the next one after an action)
  // only once the reader does something in it (clicks, scrolls, types there).
  const shownUnread = useRef<string[] | null>(null);
  if (thread.data && !shownUnread.current) shownUnread.current = unreadShown(thread.data.messages, messageId);
  const autoOpened = useRef<boolean | null>(null);
  if (autoOpened.current === null) autoOpened.current = useListOrder.getState().autoOpened === id;
  const [engaged, setEngaged] = useState(false);
  const engage = () => {
    if (autoOpened.current && !engaged) setEngaged(true);
  };
  const visible = usePageVisible();
  const actRef = useRef(act);
  actRef.current = act;
  const marked = useRef(false);
  const markRead = (messageIds: string[]) => {
    if (messageIds.length) actRef.current([id], "markRead", { undoable: false, silent: true, messageIds });
  };
  useEffect(() => {
    if (useListOrder.getState().autoOpened === id) useListOrder.getState().setAutoOpened(null);
  }, [id]);
  const hasData = !!thread.data;
  useEffect(() => {
    if (marked.current || !mayMarkRead({ loaded: hasData, visible, autoOpened: autoOpened.current === true, engaged })) return;
    marked.current = true;
    markRead(shownUnread.current ?? []);
  }, [hasData, visible, engaged]);

  // Focus the subject once it is there, so keyboard and screen-reader users land in the conversation.
  const loaded = thread.isSuccess;
  const failed = thread.isError;
  // TASK-047: a conversation that is gone (404) is not an error. When its draft was just sent from here, Gmail-like, the
  // view goes back to its list (the shell's empty reading state beside it); otherwise a calm note says it is gone.
  const gone = thread.error instanceof ApiError && thread.error.status === 404;
  const drafts = useRef(new Set<string>());
  for (const m of thread.data?.messages ?? []) if (m.draftId) drafts.current.add(m.draftId);
  const accepted = useSends((s) => s.accepted);
  const sentHere = accepted.some((draftId) => drafts.current.has(draftId));
  // Only drafts in it: once sent, it is no longer in Drafts and is a different conversation (the sent message).
  const draftsOnly = !!thread.data && thread.data.messages.every((m) => m.draft);
  const backToList = sentHere && (draftsOnly || gone);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (backToList) closeRef.current();
  }, [backToList]);
  // Opened by an advance (the previous one left the list) or by the list's arrows, focus stays on its row in the list
  // (TASK-035-1, TASK-021b). A view that loads while the shell already moves on to another thread (arrows pressed
  // quickly) does not take focus either.
  useEffect(() => {
    if (!whole || !messageId) return;
    const el = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
    el?.scrollIntoView({ block: "start" });
  }, [whole, messageId]);
  useEffect(() => {
    if (!loaded && !failed) return;
    const order = useListOrder.getState();
    if (order.advanced === id) order.setAdvanced(null);
    else if (loaded && order.advanced === null) heading.current?.focus();
  }, [id, loaded, failed]);

  if (thread.isPending) return <p className="p-8 text-muted">{t("read.loading")}</p>;
  if (backToList) return null;
  if (gone)
    return (
      <div role="status" className="p-8">
        <h2 className="font-read text-xl font-semibold">{t("read.gone.title")}</h2>
        <p className="mt-1 text-muted">{t("read.gone.body")}</p>
        <button type="button" onClick={onClose} className="mt-3 font-semibold underline underline-offset-4">
          {t("read.back")}
        </button>
      </div>
    );
  if (thread.isError)
    return (
      <div role="alert" className="p-8">
        <p className="text-danger">{t("read.loadError")}</p>
        <div className="mt-2 flex gap-4">
          <button type="button" onClick={() => void thread.refetch()} className="font-semibold underline underline-offset-4">
            {t("shell.retry")}
          </button>
          <button type="button" onClick={onClose} className="font-semibold underline underline-offset-4">
            {t("read.back")}
          </button>
        </div>
      </div>
    );

  const d = thread.data;
  // With several mailboxes, say which one the conversation (and so the reply's sender) belongs to.
  const mailbox = mailboxes.length > 1 ? byId.get(d.mailboxId) : undefined;
  const replyTo = [...d.messages].reverse().find((m) => !m.draft)?.id;
  const initiallyOpen = new Set([...(openAtStart.current ?? []), ...(replyTo ? [replyTo] : []), ...(messageId ? [messageId] : [])]);
  const openIds = chosen ?? initiallyOpen;
  const allOpen = d.messages.every((m) => openIds.has(m.id));
  /** "Strni vse" keeps the newest message open. */
  const newest = d.messages.at(-1)?.id;
  // One message shown (TASK-051): a message that is no longer in the conversation shows the whole of it.
  const single = !whole && messageId ? d.messages.find((m) => m.id === messageId) : undefined;
  const closeAndFocus = () => {
    // Back in the list the row keeps keyboard focus (and the list its scroll position: it stays mounted).
    useListOrder.getState().setFocus(closeFocus(id, single?.id));
    onClose();
  };
  const flagged = d.messages.some((m) => m.flagged);
  const move = quickMove(actionView);
  const run = (a: ThreadAction) => {
    const go = () => {
      act([id], a, { undoable: !isFinal(a) });
      if (!stays(a)) {
        if (!onRemove([id])) onClose();
      } else if (a === "markUnread") onClose();
    };
    // Discarding the drafts cannot be undone: it asks first, as on the row (TASK-018h).
    if (a === "discardDrafts") confirmFinal(a, [{ subject: d.subject }], go);
    else go();
  };
  // TASK-018h: in Drafts the toolbar offers no move (it would take the conversation's mail along) and Delete discards.
  const remove = deleteAction(actionView);
  // TASK-070: Report spam (Not spam in Junk) where the bulk bar offers it; the label is the first to go on a narrow toolbar.
  // In Junk the first button already is "Ni vsiljena pošta" (the view's move), so it is not offered twice.
  const reported = spamAction(actionView);
  const spamOffered = reported !== move ? reported : null;
  // Snooze (TASK-059): offered where the conversation is in the Inbox; a snoozed one offers "Prekliči odložitev" instead.
  const snoozed = d.snoozedUntil ?? null;
  const snoozeOffered = !searching && (snoozed !== null || canSnooze(actionView));
  const runSnooze = (until: Date | null) => {
    snooze([id], until);
    if (!staysAfterSnooze(actionView, until) && !onRemove([id])) onClose();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-thread-toolbar className="@container flex items-center gap-1 border-b border-line px-3 py-2 md:px-5">
        <button type="button" onClick={onClose} className="flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-control px-2.5 font-semibold text-ink hover:bg-hover xl:hidden">
          <Icon name="back" size={18} />
          <span className="max-sm:sr-only">{t("read.back")}</span>
        </button>
        {actionView !== "drafts" && <ActionButton action={move} onClick={() => run(move)} />}
        {remove !== "deleteForever" && <ActionButton action={remove} onClick={() => run(remove)} />}
        {spamOffered && <ActionButton low action={spamOffered} onClick={() => run(spamOffered)} />}
        {canMoveToFolder(actionView) && (
          <MoveButton
            label
            threads={[{ id, mailboxId: d.mailboxId }]}
            before={() => {
              if (!onRemove([id])) onClose();
            }}
            className="flex min-h-10 shrink-0 items-center gap-2 rounded-control px-2.5 whitespace-nowrap text-muted hover:bg-hover hover:text-ink"
          />
        )}
        {snoozeOffered && (
          <Tooltip label={t(snoozed ? "snooze.unsnooze" : "snooze.action")}>
            <button
              type="button"
              data-toolbar-snooze={snoozed ? "off" : "on"}
              aria-haspopup={snoozed ? undefined : "dialog"}
              onClick={() => (snoozed ? runSnooze(null) : askSnooze(runSnooze))}
              className="flex min-h-10 shrink-0 items-center gap-2 rounded-control px-2.5 whitespace-nowrap text-muted hover:bg-hover hover:text-ink"
            >
              <Icon name={snoozed ? "inbox" : "snoozed"} size={19} />
              <span className="@max-[640px]:sr-only">{t(snoozed ? "snooze.unsnooze" : "snooze.action")}</span>
            </button>
          </Tooltip>
        )}
        {ai.ready && (
          <Tooltip label={t("assist.summary.tip")}>
            <button
              type="button"
              aria-pressed={summaryShown}
              onClick={toggleSummary}
              className={`flex min-h-10 shrink-0 items-center gap-2 rounded-control px-2.5 whitespace-nowrap hover:bg-hover hover:text-ink ${summaryShown ? "bg-selected text-ink" : "text-muted"}`}
            >
              <Icon name="sparkle" size={19} />
              {/* Labelled as long as there is room: a new feature is not recognised from an icon alone. */}
              <span className="@max-[560px]:sr-only">{t("assist.summary")}</span>
            </button>
          </Tooltip>
        )}
        <span className="flex-1" />
        <ActionButton low action="markUnread" onClick={() => run("markUnread")} />
        <ActionButton low action={flagged ? "unstar" : "star"} pressed={flagged} onClick={() => run(flagged ? "unstar" : "star")} />
        {/* Side by side the list stays on screen, so the conversation needs its own way out (TASK-051); narrower, "Nazaj"
            above does it. Escape does the same (the list's keys). */}
        <Tooltip label={t("read.close")} shortcut={["Esc"]}>
          <button
            type="button"
            data-close-thread
            aria-label={t("read.close")}
            aria-keyshortcuts="Escape"
            onClick={closeAndFocus}
            className="ml-1 grid size-10 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink max-xl:hidden"
          >
            <Icon name="close" size={19} />
          </button>
        </Tooltip>
      </div>
      <div
        data-thread-content
        onPointerDownCapture={engage}
        onKeyDownCapture={engage}
        onWheelCapture={engage}
        onTouchStartCapture={engage}
        onScroll={engage}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-6 pb-28 md:px-10 md:pb-0"
      >
        {/* h2: the list title is the page's h1 (both are visible on wide screens). */}
        <h2 ref={heading} tabIndex={-1} className="font-read text-[26px] leading-tight font-semibold outline-none md:text-[28px]">
          {d.subject?.trim() || t("list.noSubject")}
        </h2>
        <p className="mt-1.5 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>{tn("read.messages", d.messages.length)}</span>
          {snoozed && (
            <span data-snoozed-until className="flex items-center gap-1 font-semibold text-ink">
              <Icon name="snoozed" size={15} />
              {t("snooze.until", { time: snoozeTime(snoozed, locale) })}
            </span>
          )}
          {/* TASK-075: why an old conversation is on top of the Inbox; visible text, so it works without hover. */}
          {d.wokeAt && !snoozed && (
            <span data-woke-at className="flex items-center gap-1 font-semibold text-brand">
              <Icon name="snoozed" size={15} />
              {t("snooze.woke", { time: snoozeTime(d.wokeAt, locale) })}
            </span>
          )}
          {single && (
            <>
              <span>{t("read.single.note")}</span>
              <button
                type="button"
                data-show-whole
                onClick={() => {
                  setWhole(true);
                  // The reader asked for the rest of the conversation: what is unread in it now is shown (and read) too.
                  markRead(unreadShown(d.messages).filter((m) => !shownUnread.current?.includes(m)));
                }}
                className="font-semibold text-ink underline underline-offset-4"
              >
                {t("read.single.all")}
              </button>
            </>
          )}
          {!single && d.messages.length > 1 && (
            <button type="button" data-expand-all aria-pressed={allOpen} onClick={() => setChosen(allOpen ? new Set(newest ? [newest] : []) : new Set(d.messages.map((m) => m.id)))} className="font-semibold text-ink underline underline-offset-4">
              {t(allOpen ? "read.collapseAll" : "read.expandAll")}
            </button>
          )}
          {mailbox && (
            <span className="flex min-w-0 items-center gap-1.5">
              <MailboxMarker marker={mailbox.marker} className="size-2" />
              <span className="truncate">{t("read.inMailbox", { address: mailbox.address })}</span>
            </span>
          )}
        </p>
        {summaryShown && (
          <SummaryPanel
            key={id}
            threadId={id}
            nonce={asked ? summary.nonce : null}
            stored={storedSummary}
            onClose={() => {
              setSummary(null);
              setHidden(id);
            }}
          />
        )}
        {(single ? [single] : d.messages).map((m) => (
          <MessageCard
            key={m.id}
            meta={m}
            expanded={openIds.has(m.id)}
            onToggle={(expand) => setChosen((prev) => {
              const next = new Set(prev ?? openIds);
              if (expand) next.add(m.id);
              else next.delete(m.id);
              return next;
            })}
            thread={{ subject: d.subject, mailboxId: d.mailboxId }}
            last={single ? !m.draft : m.id === replyTo}
            collapsible={d.messages.length > 1 && !single}
            mailboxAddress={byId.get(d.mailboxId)?.address}
          />
        ))}
      </div>
    </div>
  );
}
