"use client";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { dateGroup, listDate, type DateGroup } from "@dt-mail/core";
import { ApiError, isFinal, isUnauthenticated, staysInSearch, staysInView, type Nudge, type ThreadAction, type ThreadSummary, type View, type ViewAction } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { actionsFor, canStar, deleteAction, quickActions, SPAM_ARIA, SPAM_KEY, spamAction, useEmptyTrash, useThreadAction, useViewAction } from "../_lib/thread-actions";
import { bannerState, headerCheck, needsConfirm, worksOnView } from "../_lib/select-all";
import { browserTimeZone, listHref, markMatches, matchWords } from "../_lib/search";
import { useMovePicker, useMoveToFolder } from "../_lib/folders";
import { beginDrag, canDragFrom, roleDropAction, useDragMove, useFinePointer, type DragSession } from "../_lib/drag-move";
import { reconcile, SETTLE_AFTER_HIDDEN_MS, settleUnread, useKept, withKept } from "../_lib/unread-view";
import { useMailboxes, useScopeCounts, useScopeMailboxes, type MailboxInfo } from "../_lib/use-mailboxes";
import { useConfirm } from "./ConfirmDialog";
import { useToast } from "../_lib/toast";
import { Icon, type IconName } from "./Icon";
import { MailboxMarker } from "./MailboxMarker";
import { Tooltip } from "./Tooltip";
import { WokeMark } from "./WokeMark";
import { DraftBadge } from "./DraftBadge";
import { closeFocus, SIDE_BY_SIDE, useListOrder } from "../_lib/open-next";
import { expandable, subRows, useExpanded } from "../_lib/sub-rows";
import { useMessageStar } from "../_lib/message-star";
import { lockDirection, settle, startsAwayFromEdge, swipeActions, swipeOffset, swipeWidth, SWIPE_BUTTON } from "../_lib/swipe";
import { listKey, moveTo, nearEnd, whereIs } from "../_lib/list-keys";
import { extendSelect, rangeSelect, toggleOne } from "../_lib/range-select";
import { localPartOf } from "../_lib/mailboxes";
import { nudgesKey, withNudges } from "../_lib/nudges";
import { useNudgesBar } from "../_lib/nudges-bar";
import { NudgeLine, NudgesBar } from "./Nudges";
import { canSnooze, snoozeTime, staysAfterSnooze, useSnooze, useSnoozePicker } from "../_lib/snooze";
import type { OnRemove } from "./MailShell";

const ACTION_ICON: Record<ThreadAction, IconName> = {
  archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "restore", markRead: "opened",
  markUnread: "read", star: "starred", unstar: "starred", spam: "junk", notSpam: "inbox", deleteForever: "trashForever",
  discardDrafts: "trash",
};

const subjectOf = (th: Pick<ThreadSummary, "subject">, t: (k: "list.noSubject") => string) => th.subject?.trim() || t("list.noSubject");

function sender(th: ThreadSummary): string {
  const names = th.participants.map((p) => p.name ?? p.address);
  return names.join(", ") || "—";
}

/**
 * Delete forever (TASK-023-1) and discarding drafts (TASK-018h) ask first: they cannot be undone; `run` sends the action
 * once the user confirmed. No undo in the toast: the server has nothing to put back.
 */
export function useConfirmFinal() {
  const { t, tn } = useT();
  const ask = useConfirm((s) => s.ask);
  // One conversation is named by its subject (one line, cut with an ellipsis); two or more are counted.
  return (action: "deleteForever" | "discardDrafts", threads: Pick<ThreadSummary, "subject">[], run: () => void) =>
    ask({
      ...(threads.length === 1
        ? { title: t(`${action}.titleOne`), body: t(`${action}.bodyOne`), subject: subjectOf(threads[0]!, t) }
        : { title: tn(`${action}.title`, threads.length), body: t(`${action}.body`) }),
      confirmLabel: t(`action.${action}`),
      onConfirm: run,
    });
}

/** The actions Backspace and Delete trigger (TASK-021b), which name the keys in their tooltips. */
const onDeleteKey = (a: ThreadAction) => a === "trash" || a === "discardDrafts";

/** The star key's hint in tooltips and for assistive technology (TASK-034c). */
export const STAR_KEY = ["S"];
export const STAR_ARIA = "s";

/** Delete forever and discard: ink at rest like their neighbours, the danger colour on hover and keyboard focus. */
const dangerOnHover = (a: ThreadAction) => (isFinal(a) ? "hover:text-danger focus-visible:text-danger" : "");

/** After a row leaves the list, keyboard focus goes to its neighbour (or the list title), never to <body>. */
function focusAfterRemoval(li: HTMLElement | null) {
  // The neighbouring conversation's row: the messages listed under a conversation (TASK-051) are not rows to land on.
  const neighbour = (dir: "nextElementSibling" | "previousElementSibling") => {
    let n = li?.[dir] ?? null;
    while (n && !n.matches("li[data-thread-id]")) n = n[dir];
    return n as HTMLElement | null;
  };
  const next = neighbour("nextElementSibling") ?? neighbour("previousElementSibling");
  requestAnimationFrame(() => (next?.querySelector<HTMLElement>("input") ?? document.getElementById("list-title"))?.focus());
}

type Act = ReturnType<typeof useThreadAction>;

/** The key hint of Delete (to Trash) in its tooltips, and the keys for assistive technology (TASK-021b). */
export const TRASH_KEY = ["⌫"];
export const TRASH_ARIA = "Backspace Delete";

/** Text with the searched words in semibold ink (search results; no colour, so it reads in both themes). */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length) return text;
  return markMatches(text, words).map((p, i) => (p.hit ? <mark key={i} className="bg-transparent font-semibold text-ink group-data-unread:underline group-data-unread:underline-offset-2">{p.text}</mark> : p.text));
}

/** The operators the empty state teaches: example (in the user's language where it has words) and what it does. */
const OPERATORS = ["from", "to", "subject", "phrase", "not", "attachment", "unread", "starred", "folder", "after", "before"] as const;

/** The search states share one layout: a line in ink, muted text, then what to do. */
function SearchState({ title, children, live = false }: { title: string; children: ReactNode; live?: boolean }) {
  return (
    <div role={live ? "status" : undefined} className="border-t border-line px-4 py-7 text-muted md:px-5">
      <p className="font-semibold text-ink">{title}</p>
      {children}
    </div>
  );
}

type Snooze = ReturnType<typeof useSnooze>;

/**
 * The Snooze control of a row, the bulk bar and the open conversation (TASK-059): in the Inbox and Unread it opens the
 * picker; in Snoozed it is "Prekliči odložitev" (back to the Inbox now). `ids()` and `before()` run when the user acts
 * (the rows leaving the view are known then). Nothing elsewhere.
 */
export function SnoozeButton({ view, ids, snooze, before, className, size = 18, subject, onDone }: { view: View; ids: () => string[]; snooze: Snooze; before?: (until: Date | null) => void; className: string; size?: number; subject?: string; onDone?: () => void }) {
  const { t } = useT();
  const ask = useSnoozePicker((s) => s.ask);
  const off = view === "snoozed";
  if (!off && !canSnooze(view)) return null;
  const label = t(off ? "snooze.unsnooze" : "snooze.action");
  const run = (until: Date | null) => {
    const chosen = ids();
    before?.(until);
    snooze(chosen, until);
    onDone?.();
  };
  return (
    <Tooltip {...(size === 18 ? { beside: "[data-row-bar]" } : {})} label={label}>
      <button
        type="button"
        data-snooze={off ? "off" : "on"}
        aria-haspopup={off ? undefined : "dialog"}
        aria-label={subject ? `${label}: ${subject}` : label}
        onClick={() => (off ? run(null) : ask(run))}
        className={className}
      >
        <Icon name={off ? "inbox" : "snoozed"} size={size} />
      </button>
    </Tooltip>
  );
}

function Row({ th, selected, selecting, onPick, view, href, open, mailbox, act, stays, onRemove, words = [], roving, expanded, onToggle, swipeOpen, onSwipe, nudge, snooze, snoozeView, onDragStart }: {
  /** Drag to a sidebar folder (TASK-072): present on a mouse or trackpad in a list that has a target; absent otherwise. */
  onDragStart: ((e: React.DragEvent<HTMLLIElement>) => void) | undefined;
  snooze: Snooze;
  /** The view snooze is offered for: the list's own; none on search results. */
  snoozeView: View;
  /** A reply reminder (TASK-064): the row is on top of the Inbox with "Sent 3 days ago" and Follow up / Dismiss. */
  nudge?: Nudge | undefined;
  onRemove: OnRemove;
  /** Swipe left on a phone (TASK-062): this row shows its buttons; `onSwipe` opens it (closing any other) or closes it. */
  swipeOpen: boolean;
  onSwipe: (open: boolean) => void;
  /** A conversation with several messages lists them under its row (TASK-051): `onToggle` is its chevron, absent for one message. */
  expanded: boolean;
  onToggle: (() => void) | undefined;
  /** The one row whose link is in the Tab order (roving tabindex, TASK-021b); the arrows move between the links. */
  roving: boolean;
  /** Searched words, marked in the subject and snippet. */
  words?: readonly string[];
  th: ThreadSummary;
  /** In All inboxes with more than one mailbox: which one the thread belongs to. */
  mailbox: MailboxInfo | undefined;
  selected: boolean;
  selecting: boolean;
  /** A checkbox change or a modified click: "toggle" the row, or "range" from the anchor to it (Shift, TASK-015c). */
  onPick: (kind: "toggle" | "range") => void;
  view: View;
  href: string;
  open: boolean;
  act: Act;
  stays: (action: ThreadAction) => boolean;
}) {
  const { t, locale } = useT();
  const confirmFinal = useConfirmFinal();
  const unread = th.unreadCount > 0;
  const quick = quickActions(view, unread, th.flagged);
  const starAction: ThreadAction = th.flagged ? "unstar" : "star";
  const starrable = canStar(view);
  const showBox = selected || selecting;
  /** Unstar from the mark: like the hover bar's star (the open conversation leaving in Z zvezdico opens the next). */
  const starRow = (li: HTMLElement | null) => {
    if (!stays(starAction) && !onRemove([th.id])) focusAfterRemoval(li);
    act([th.id], starAction, { undoable: true });
  };
  const runAction = (a: ThreadAction, li: HTMLElement | null) => {
    const run = () => {
      // The open conversation leaving: the shell opens the next one and focuses its row (TASK-035-1).
      if (!stays(a) && !onRemove([th.id])) focusAfterRemoval(li);
      act([th.id], a, { undoable: !isFinal(a) });
    };
    if (isFinal(a)) confirmFinal(a, [th], run);
    else run();
  };
  // Swipe left (TASK-062): touch only, not while a selection exists. `drag` is the live offset while a finger is down.
  const swipeBtns = swipeActions(view);
  const width = swipeWidth(swipeBtns.length);
  const [drag, setDrag] = useState<number | null>(null);
  const offset = drag ?? (swipeOpen ? -width : 0);
  const touch = useRef<{ id: number; x: number; y: number; t: number; lastX: number; lastT: number; v: number; base: number; locked: boolean } | null>(null);
  const justSwiped = useRef(false);
  const endTouch = (cancelled: boolean) => {
    const g = touch.current;
    touch.current = null;
    if (!g?.locked) return;
    const o = swipeOffset(g.base, g.lastX - g.x, width);
    const to = cancelled && Math.abs(o) < width ? (g.base ? "open" : "closed") : settle(o, g.v, width);
    setDrag(null);
    onSwipe(to === "open");
    // The click some browsers still send after a drag must not open the thread.
    justSwiped.current = true;
    setTimeout(() => (justSwiped.current = false), 80);
  };
  const swipeHandlers = selecting
    ? {}
    : {
        onPointerDown: (e: React.PointerEvent<HTMLLIElement>) => {
          if (e.pointerType !== "touch" || !e.isPrimary || !startsAwayFromEdge(e.clientX, window.innerWidth)) return;
          if ((e.target as HTMLElement).closest("input, label, [data-expand], [data-row-star]")) return;
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, lastX: e.clientX, lastT: e.timeStamp, v: 0, base: swipeOpen ? -width : 0, locked: false };
        },
        onPointerMove: (e: React.PointerEvent<HTMLLIElement>) => {
          const g = touch.current;
          if (!g || g.id !== e.pointerId) return;
          const dx = e.clientX - g.x;
          if (!g.locked) {
            const dir = lockDirection(dx, e.clientY - g.y);
            if (!dir) return;
            // A scroll keeps the browser's (touch-action: pan-y); an open row closes under it (the list's scroll).
            if (dir === "v" || (dx > 0 && !g.base)) return void (touch.current = null);
            g.locked = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          const dt = e.timeStamp - g.lastT;
          if (dt > 0) g.v = (e.clientX - g.lastX) / dt;
          g.lastX = e.clientX;
          g.lastT = e.timeStamp;
          setDrag(swipeOffset(g.base, dx, width));
        },
        onPointerUp: (e: React.PointerEvent<HTMLLIElement>) => touch.current?.id === e.pointerId && endTouch(false),
        onPointerCancel: (e: React.PointerEvent<HTMLLIElement>) => touch.current?.id === e.pointerId && endTouch(true),
      };
  const quickButton = (a: ThreadAction) => (
    <Tooltip key={a} beside="[data-row-bar]" label={t(`action.${a}`)} shortcut={onDeleteKey(a) ? TRASH_KEY : a === "star" || a === "unstar" ? STAR_KEY : undefined}>
      <button
        type="button"
        data-action={a}
        aria-keyshortcuts={onDeleteKey(a) ? TRASH_ARIA : a === "star" || a === "unstar" ? STAR_ARIA : undefined}
        aria-label={`${t(`action.${a}`)}: ${subjectOf(th, t)}`}
        onClick={(e) => runAction(a, e.currentTarget.closest("li"))}
        className={`grid size-7 place-items-center rounded-[4px] hover:bg-hover ${dangerOnHover(a)} ${a === "unstar" ? "text-star" : ""}`}
      >
        <Icon name={ACTION_ICON[a]} size={18} filled={a === "unstar"} />
      </button>
    </Tooltip>
  );
  return (
    <li
      {...swipeHandlers}
      {...(onDragStart ? { draggable: true, onDragStart, onDragEnd: () => useDragMove.getState().end() } : {})}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-thread-id={th.id}
      data-swipe={offset !== 0 ? (drag !== null ? "drag" : "open") : undefined}
      style={offset !== 0 ? ({ "--dt-swipe": `${offset}px` } as React.CSSProperties) : undefined}
      data-open={open || undefined}
      data-expanded={onToggle ? expanded : undefined}
      data-nudged={nudge ? true : undefined}
      data-nudge-group={nudge ? true : undefined}
      // A Shift-click would extend the browser's text selection over the rows: it never starts (TASK-015c). The clicked
      // checkbox or link still takes focus, so Shift+↑/↓ go on from this row.
      onMouseDown={(e) => {
        if (!e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        (e.target as HTMLElement).closest<HTMLElement>("input, a")?.focus({ preventScroll: true });
      }}
      className="group relative grid touch-pan-y grid-cols-[40px_1fr] overflow-x-clip border-t border-line pr-4 hover:bg-hover data-nudge-group:bg-chip/40 data-nudge-group:shadow-[inset_3px_0_0_var(--dt-color-brand)] data-swipe:[&>*:not([data-swipe-actions])]:translate-x-[var(--dt-swipe)] data-[swipe=open]:[&>*:not([data-swipe-actions])]:transition-transform data-[swipe=open]:[&>*:not([data-swipe-actions])]:duration-150 has-[>a:focus-visible]:bg-hover has-[>a:focus-visible]:[outline:2px_solid_var(--dt-color-ink)] has-[>a:focus-visible]:[outline-offset:-2px] data-open:bg-selected data-open:shadow-[inset_3px_0_0_var(--dt-color-ink)] data-selected:bg-selected data-selected:shadow-[inset_3px_0_0_var(--dt-color-ink)] md:pr-5"
    >
      {/* One leading slot: the unread block at rest, the checkbox on hover, focus or while selecting. The whole slot is
          the hit area (≥ 44 px tall), so on phones a tap on the block starts a selection. */}
      <label className="relative flex cursor-pointer justify-center pt-3.5">
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => onPick((e.nativeEvent as MouseEvent).shiftKey ? "range" : "toggle")}
          aria-label={`${t("list.select")}: ${subjectOf(th, t)}`}
          className={`dt-check relative z-10 ${showBox ? "" : "opacity-0 focus-visible:opacity-100 md:group-hover:opacity-100"}`}
        />
        {unread && (
          <span
            role="img"
            aria-label={t("list.unreadMark")}
            className={`absolute top-[19px] size-2.5 bg-brand outline outline-1 outline-ink dark:outline-0 ${showBox ? "invisible" : "group-has-[input:focus-visible]:invisible md:group-hover:invisible"}`}
          />
        )}
      </label>
      {onToggle && (
        // Under the checkbox slot, over the row's label (outside the link): a click neither opens the conversation nor
        // touches the selection. →/← do the same from the keyboard; it is in the Tab order with the row's link.
        // Only the bottom 24 px of the slot: on a phone a row is ~80 px tall and a tap on the block lands in the slot's
        // middle, where the browser's touch adjustment would snap it to a button within ~15 px. The middle stays the
        // checkbox's.
        <Tooltip label={t(expanded ? "list.collapseThread" : "list.expandThread")}>
          <button
            type="button"
            data-expand
            tabIndex={roving ? 0 : -1}
            aria-expanded={expanded}
            aria-label={`${t(expanded ? "list.collapseThread" : "list.expandThread")}: ${subjectOf(th, t)}`}
            onClick={onToggle}
            className="absolute bottom-0 left-0 z-10 grid h-6 w-10 place-items-center text-muted hover:text-ink"
          >
            <span aria-hidden className={`grid transition-transform ${expanded ? "" : "-rotate-90"}`}>
              <Icon name="chevron" size={17} />
            </span>
          </button>
        </Tooltip>
      )}
      {/* The text opens the conversation (?thread=); the checkbox slot and quick actions stay separate controls. Its
          keyboard focus is drawn as an inset ring around the whole row (above), clear of the text (TASK-021b). */}
      <Link
        href={href}
        aria-current={open || undefined}
        tabIndex={roving ? 0 : -1}
        // Shift-click selects the range and Cmd/Ctrl-click toggles the row; neither opens the thread (TASK-015c).
        onClick={(e) => {
          // A tap on an open row, or the click after a swipe, only closes it (TASK-062).
          if (justSwiped.current || swipeOpen) {
            e.preventDefault();
            if (swipeOpen) onSwipe(false);
            return;
          }
          if (!e.shiftKey && !e.metaKey && !e.ctrlKey) return;
          e.preventDefault();
          onPick(e.shiftKey ? "range" : "toggle");
        }}
        className="min-w-0 py-2 leading-snug focus-visible:outline-none"
      >
        {/* Three steps of weight, like Outlook (TASK-079): the sender leads (larger, always semibold), the subject is
            plain text a size down, the preview a size further down in muted. Unread lifts the sender and subject. */}
        <p className="flex items-baseline gap-2 text-[16px]">
          <span className={`min-w-0 flex-1 truncate ${unread ? "font-bold" : "font-semibold"}`}>
            {sender(th)}
            {th.messageCount > 1 && <span className="ml-1.5 text-[13px] font-normal text-muted">{th.messageCount}</span>}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 self-center text-muted">
            {th.hasAttachments && <Icon name="clip" size={15} label={t("list.attachment")} />}
          </span>
          {view === "snoozed" && th.snoozedUntil ? (
            // Snoozed (TASK-059): when it comes back, not when it arrived.
            <time dateTime={th.snoozedUntil} data-snoozed-until aria-label={t("snooze.until", { time: snoozeTime(th.snoozedUntil, locale) })} className="flex shrink-0 items-center gap-1 text-[13px] font-semibold text-ink tabular-nums">
              <Icon name="snoozed" size={14} />
              {snoozeTime(th.snoozedUntil, locale)}
            </time>
          ) : (
          <>
            {th.wokeAt && <WokeMark wokeAt={th.wokeAt} className="self-center" />}
            <time dateTime={th.lastMessageAt} className={`shrink-0 text-[12.5px] tabular-nums ${unread ? "font-bold text-ink" : "text-muted"}`}>
              {listDate(th.lastMessageAt, new Date(), locale)}
            </time>
          </>
          )}
          {/* The starred mark's slot at the row's right edge, reserved on every row so the dates stay aligned. The mark
              is drawn here; the button over it (below, outside the link) is its hit area. */}
          <span className="flex w-5 shrink-0 items-center justify-end self-center text-star">
            {th.flagged && <Icon name="starred" size={15} label={t("list.starred")} filled />}
          </span>
        </p>
        <p className={`mt-0.5 flex items-baseline gap-2 text-[14.5px] ${unread ? "font-semibold" : ""} ${th.subject?.trim() ? "" : "italic"}`}>
          {th.draftCount > 0 && <DraftBadge className="self-center" />}
          <span className="min-w-0 truncate"><Marked text={subjectOf(th, t)} words={words} /></span>
        </p>
        <p className="flex min-w-0 items-baseline gap-2.5 text-[13.5px] text-muted">
          {mailbox && (
            <span className="flex max-w-[45%] shrink-0 items-center gap-1.5 self-center text-[12.5px] font-semibold text-chip-ink" title={mailbox.address}>
              <MailboxMarker marker={mailbox.marker} className="size-2" />
              <span aria-hidden data-mailbox-label className="truncate">{mailbox.label}</span>
              <span className="sr-only">{t("list.inMailbox", { address: mailbox.address })}</span>
            </span>
          )}
          <span className="min-w-0 flex-1 truncate"><Marked text={th.snippet ?? ""} words={words} /></span>
        </p>
      </Link>
      {nudge && <NudgeLine nudge={nudge} th={th} />}
      {/* The starred mark unstars in one click (TASK-034c). A 36 px square over the mark, outside the link, so a click
          neither opens the thread nor touches the selection or the range anchor; kept out of the Tab order (the hover
          bar's star and the "s" key are the keyboard way). Where starring is not offered (Trash, Junk) it is not a button. */}
      {th.flagged && starrable && (
        <button
          type="button"
          data-row-star
          tabIndex={-1}
          aria-label={`${t("action.unstar")}: ${subjectOf(th, t)}`}
          onClick={(e) => starRow(e.currentTarget.closest("li"))}
          className="absolute top-px right-2 grid size-9 place-items-center rounded-control md:right-3"
        />
      )}
      {/* Quick actions on hover or keyboard focus (desktop), over the snippet's end; the time stays visible. Also while
          one of them has a confirm dialog open, so focus can return to it. Focus on the row's link or a button shows
          it; on the checkbox only keyboard focus (`:focus-visible`): after a mouse action focus moves to the next row's
          checkbox (never to <body>), and that row must not show a bar where the pointer is not (TASK-035-1). `:hover`
          is the browser's own, so it follows the pointer when the rows reflow under it. Hidden by opacity, not
          `display`, so its buttons stay in the Tab order: a `:has()` condition that hides them while focus moves from
          the link would drop the focus to <body>. Without the pointer it takes no clicks. */}
      <div data-row-actions className="pointer-events-none absolute right-3 bottom-1 flex items-center opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[a:focus,button:focus,input:focus-visible]:opacity-100 has-[[data-confirm-opener]]:opacity-100 max-md:!hidden">
        {/* The snippet fades out under the buttons instead of being cut mid-letter. */}
        <span aria-hidden className="h-8 w-14 bg-gradient-to-r from-transparent to-hover to-70% group-data-selected:to-selected group-data-open:to-selected" />
        <div data-row-bar className="flex gap-0.5 rounded-control border border-line bg-surface p-0.5 shadow-sm">
        {quick.filter((a) => a !== "star" && a !== "unstar").map(quickButton)}
        <SnoozeButton
          view={snoozeView}
          ids={() => [th.id]}
          snooze={snooze}
          subject={subjectOf(th, t)}
          before={(until) => {
            const li = document.querySelector<HTMLElement>(`li[data-thread-id="${th.id}"]`);
            if (!staysAfterSnooze(view, until) && !onRemove([th.id])) focusAfterRemoval(li);
          }}
          className="grid size-7 place-items-center rounded-[4px] hover:bg-hover"
        />
        {quick.filter((a) => a === "star" || a === "unstar").map(quickButton)}
        </div>
      </div>
      {/* The swipe buttons (TASK-062), under the sliding row at its right edge; only while the row is moved, so the hover
          bar, the keys and the checkbox stay the ways for a mouse and a keyboard. */}
      {offset !== 0 && (
        <div data-swipe-actions className="absolute inset-y-0 right-0 flex md:hidden" style={{ width }}>
          {swipeBtns.map((a) => (
            <button
              key={a}
              type="button"
              data-swipe-action={a}
              aria-label={`${t(`action.${a}`)}: ${subjectOf(th, t)}`}
              onClick={(e) => runAction(a, e.currentTarget.closest("li"))}
              style={{ width: SWIPE_BUTTON }}
              className={`flex touch-manipulation flex-col items-center justify-center gap-1 text-[12px] font-semibold ${isFinal(a) || a === "trash" ? "bg-danger text-surface" : "bg-ink text-inverse"}`}
            >
              <Icon name={ACTION_ICON[a]} size={20} />
              <span aria-hidden>{t(`action.${a}`)}</span>
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

/**
 * The messages of an expanded conversation, newest first (TASK-051), as rows under its row: sender, first line, time, a
 * Sent or Draft badge, bold while unread. A row opens that one message in the reading pane. They come from the
 * conversation's own detail (`GET /threads/{id}`, scoped to the caller), the same cache the reading pane uses.
 */
/**
 * A date section's header in the list (TASK-079), like Outlook's "Yesterday". Not a row: keys and focus skip it, and it
 * is not a list item to assistive technology (the list counts conversations); its text is still read in order.
 */
function DateHeader({ group }: { group: DateGroup }) {
  const { t } = useT();
  return (
    <li role="presentation" data-date-group={group} className="border-t border-line bg-paper px-4 pt-3 pb-1 text-[12.5px] font-semibold text-muted md:px-5">
      {t(`list.group.${group}`)}
    </li>
  );
}

function SubRows({ th, hrefFor, openMessageId, openThread, activeSub, starrable }: { th: ThreadSummary; hrefFor: (id: string, message?: string) => string; openMessageId: string | undefined; openThread: boolean; activeSub: string | null; starrable: boolean }) {
  const { t, locale } = useT();
  const star = useMessageStar(th.id);
  const api = useApi();
  const detail = useQuery({ queryKey: ["thread", th.id], queryFn: () => api.thread(th.id), staleTime: 10_000, retry: (n, e) => !isUnauthenticated(e) && n < 1 });
  const rows = useMemo(() => subRows(detail.data?.messages ?? []), [detail.data]);
  const shell = "grid grid-cols-[40px_1fr] pr-4 md:pr-5";
  if (!detail.data)
    return detail.isError ? (
      <li data-sub-status role="alert" className={`${shell} text-sm`}>
        <span />
        <span className="py-2 pl-3">
          <span className="text-danger">{t("list.subFailed")}</span>{" "}
          <button type="button" onClick={() => void detail.refetch()} className="font-semibold underline underline-offset-4">
            {t("list.subRetry")}
          </button>
        </span>
      </li>
    ) : (
      <li data-sub-status className={`${shell} text-sm text-muted`}>
        <span />
        <span className="py-2 pl-3">{t("list.subLoading")}</span>
      </li>
    );
  return (
    <>
      {rows.map((r) => {
        const open = openThread && r.id === openMessageId;
        const badge = r.badge ? t(r.badge === "draft" ? "list.badge.draft" : "list.badge.sent") : null;
        return (
          <li
            key={r.id}
            data-sub-row
            data-parent-thread={th.id}
            data-message-id={r.id}
            data-unread={r.unread || undefined}
            data-open={open || undefined}
            className={`group relative ${shell} hover:bg-hover has-[>a:focus-visible]:bg-hover has-[>a:focus-visible]:[outline:2px_solid_var(--dt-color-ink)] has-[>a:focus-visible]:[outline-offset:-2px] data-open:bg-selected data-open:shadow-[inset_3px_0_0_var(--dt-color-ink)]`}
          >
            <span />
            <Link href={hrefFor(th.id, r.id)} aria-current={open || undefined} tabIndex={activeSub === r.id ? 0 : -1} className="min-w-0 py-1.5 pl-3 leading-snug focus-visible:outline-none">
              <p className="flex items-baseline gap-2">
                <span className={`min-w-0 truncate ${r.unread ? "font-bold" : ""}`}>
                  {r.unread && <span className="sr-only">{t("list.unreadMark")}: </span>}
                  {r.who ?? t("read.me")}
                </span>
                {r.badge === "draft" ? <span data-badge="draft" className="contents"><DraftBadge className="self-center" /></span> : badge && <span data-badge={r.badge} className="shrink-0 self-center rounded-[3px] border border-line px-1.5 text-[11.5px] leading-[1.5] font-semibold text-muted">{badge}</span>}
                <span className="flex-1" />
                <time dateTime={r.at} className={`shrink-0 text-[13px] tabular-nums ${r.unread ? "font-bold text-ink" : "text-muted"}`}>
                  {listDate(r.at, new Date(), locale)}
                </time>
                {/* The star's slot (TASK-082), as on the conversation row: reserved so the times stay aligned; the
                    button over it (below, outside the link) draws the star. Read out here for assistive technology. */}
                <span className="flex w-5 shrink-0 justify-end self-center text-star">
                  {r.starred && !starrable && <Icon name="starred" size={15} label={t("list.starred")} filled />}
                  {r.starred && starrable && <span className="sr-only">{t("list.starred")}</span>}
                </span>
              </p>
              <p className="truncate text-[14.5px] text-muted">{r.snippet}</p>
            </Link>
            {/* A star on this one message (TASK-082): in a conversation several people answer, the user marks the replies
                that still need something. Filled while starred; otherwise an outline on hover (always on touch screens,
                which have no hover). Outside the link, so a click neither opens the message nor moves the focus; kept
                out of the Tab order, the "s" key stars the focused message. Not offered in Trash and Junk. */}
            {starrable && (
              <Tooltip label={t(r.starred ? "action.unstar" : "action.star")} shortcut={STAR_KEY}>
                <button
                  type="button"
                  data-message-star
                  aria-keyshortcuts={STAR_ARIA}
                  tabIndex={-1}
                  aria-pressed={r.starred}
                  aria-label={`${t(r.starred ? "action.unstar" : "action.star")}: ${r.who ?? t("read.me")}`}
                  onClick={() => star.mutate({ messageId: r.id, star: !r.starred })}
                  className={`absolute top-0.5 right-2 grid size-8 place-items-center rounded-control md:right-3 ${r.starred ? "text-star" : "text-muted opacity-0 group-hover:opacity-100 hover:text-ink [@media(hover:none)]:opacity-60"}`}
                >
                  <Icon name="starred" size={15} filled={r.starred} />
                </button>
              </Tooltip>
            )}
          </li>
        );
      })}
    </>
  );
}

/** The whole view chosen in the banner (TASK-045): how many threads, and the count's server time (the cutoff). */
interface AllInView {
  total: number;
  asOf: string;
}

/**
 * The bar over the list header while a selection exists: how many, the view's actions, clear. With the whole view
 * selected (TASK-045) only read and unread work (ADR-069); the others stay in their place, disabled, and say why.
 */
function BulkBar({ view, snoozeView, snooze, items, selected, setSelected, act, stays, onRemove, allInView, onViewAction }: { view: View; snoozeView: View; snooze: Snooze; items: ThreadSummary[]; selected: Set<string>; setSelected: (s: Set<string>) => void; act: Act; stays: (action: ThreadAction) => boolean; onRemove: OnRemove; allInView: AllInView | null; onViewAction: (action: ViewAction) => void }) {
  const { t, tn } = useT();
  const confirmFinal = useConfirmFinal();
  const chosen = items.filter((th) => selected.has(th.id));
  const base = actionsFor(view, allInView !== null || chosen.some((th) => th.unreadCount > 0), !allInView && chosen.every((th) => th.flagged));
  // The whole view: both read states are offered (its rows are not all loaded, so neither can be inferred).
  const actions = allInView ? base.flatMap((a): ThreadAction[] => (a === "markRead" ? ["markRead", "markUnread"] : [a])) : base;
  return (
    <div role="toolbar" aria-label={t("list.actions")} className="flex h-full items-center gap-0.5 bg-surface pr-2 pl-4 md:pr-3 md:pl-5">
      <span className="mr-auto truncate text-sm font-semibold" aria-live="polite">
        {tn("list.selected", allInView ? allInView.total : chosen.length)}
      </span>
      {actions.map((a) => {
        const off = allInView !== null && !worksOnView(a);
        return (
          <Tooltip key={a} label={off ? `${t(`action.${a}`)}: ${t("list.onlyReadForAll")}` : t(`action.${a}`)} shortcut={off ? undefined : onDeleteKey(a) ? TRASH_KEY : a === spamAction(view) ? SPAM_KEY : undefined}>
          <button
            type="button"
            data-action={a}
            aria-label={t(`action.${a}`)}
            aria-disabled={off || undefined}
            aria-description={off ? t("list.onlyReadForAll") : undefined}
            aria-keyshortcuts={!off && onDeleteKey(a) ? TRASH_ARIA : !off && a === spamAction(view) ? SPAM_ARIA : undefined}
            onClick={() => {
              if (off) return;
              if (allInView) {
                onViewAction(a as ViewAction);
                return;
              }
              const ids = [...selected];
              const run = () => {
                const advanced = !stays(a) && onRemove(ids);
                act(ids, a, { undoable: !isFinal(a) });
                setSelected(new Set());
                if (!advanced) requestAnimationFrame(() => document.getElementById("list-title")?.focus());
              };
              if (isFinal(a)) confirmFinal(a, chosen, run);
              else run();
            }}
            className={`grid size-10 place-items-center rounded-control ${off ? "cursor-not-allowed opacity-35" : `hover:bg-hover ${dangerOnHover(a)}`} ${a === "unstar" ? "text-star" : ""}`}
          >
            <Icon name={ACTION_ICON[a]} size={19} filled={a === "unstar"} />
          </button>
          </Tooltip>
        );
      })}
      {!allInView && canMoveToFolder(view) && (
        <MoveButton
          threads={chosen}
          size={19}
          before={() => {
            const advanced = !stays("trash") && onRemove([...selected]);
            setSelected(new Set());
            if (!advanced) requestAnimationFrame(() => document.getElementById("list-title")?.focus());
          }}
          className="grid size-10 place-items-center rounded-control hover:bg-hover"
        />
      )}
      {!allInView && (
        <SnoozeButton
          view={snoozeView}
          ids={() => [...selected]}
          snooze={snooze}
          size={19}
          before={(until) => {
            const advanced = !staysAfterSnooze(view, until) && onRemove([...selected]);
            setSelected(new Set());
            if (!advanced) requestAnimationFrame(() => document.getElementById("list-title")?.focus());
          }}
          className="grid size-10 place-items-center rounded-control hover:bg-hover"
        />
      )}
      <Tooltip label={t("list.clearSelection")}>
      <button type="button" aria-label={t("list.clearSelection")} onClick={() => setSelected(new Set())} className="ml-1 grid size-10 place-items-center rounded-control hover:bg-hover">
        <Icon name="close" size={18} />
      </button>
      </Tooltip>
    </div>
  );
}

/** "Premakni v" is offered where a conversation can leave for a user folder: not in Drafts, Trash or Spam (TASK-067). */
export const canMoveToFolder = (view: View) => view !== "drafts" && view !== "trash" && view !== "junk";

/**
 * "Premakni v" (TASK-067) for conversations of one mailbox: opens the folder picker; `before` runs when a folder is
 * chosen (the conversations leave the list). Conversations of several mailboxes cannot go to one folder: a toast says so.
 */
export function MoveButton({ threads, before, className, size = 18, label = false }: { threads: Pick<ThreadSummary, "id" | "mailboxId">[]; before?: () => void; className: string; size?: number; label?: boolean }) {
  const { t } = useT();
  const ask = useMovePicker((s) => s.ask);
  const toast = useToast();
  return (
    <Tooltip label={t("move.action")}>
      <button
        type="button"
        data-action="moveTo"
        aria-label={label ? undefined : t("move.action")}
        aria-haspopup="dialog"
        onClick={() => {
          const boxes = new Set(threads.map((th) => th.mailboxId));
          if (boxes.size !== 1) {
            toast.show({ message: t("move.mixed"), error: true });
            return;
          }
          ask({ mailboxId: [...boxes][0]!, threadIds: threads.map((th) => th.id), ...(before ? { onMoved: before } : {}) });
        }}
        className={className}
      >
        <Icon name="folder" size={size} />
        {label && <span className="@max-[640px]:sr-only">{t("move.action")}</span>}
      </button>
    </Tooltip>
  );
}

/**
 * The row above the list (TASK-045): the header checkbox, aligned with the rows' checkboxes (all loaded rows, mixed when
 * some are selected), and in views a "⋯" menu with "Mark all as read". Stays at the top while the list scrolls.
 */
function ListToolbar({ check, onCheck, onMarkAllRead }: { check: { checked: boolean; indeterminate: boolean }; onCheck: () => void; onMarkAllRead: (() => void) | null }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!button.current?.parentElement?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div data-list-toolbar className="sticky top-0 z-[5] flex h-11 items-center border-t border-line bg-surface pr-2 md:pr-3">
      {/* The whole 40 px slot is the hit area, like a row's (≥ 44 px tall). */}
      <label className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          checked={check.checked}
          ref={(el) => {
            if (el) el.indeterminate = check.indeterminate;
          }}
          onChange={onCheck}
          aria-label={t("list.selectAll")}
          className="dt-check"
        />
      </label>
      {onMarkAllRead && (
        <div
          className="relative ml-auto"
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              button.current?.focus();
            }
          }}
          onBlur={(e) => {
            if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
          }}
        >
          <Tooltip label={t("list.more")}>
            <button
              ref={button}
              type="button"
              aria-label={t("list.more")}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              onClick={() => setOpen((v) => !v)}
              className="grid size-10 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink aria-expanded:bg-selected aria-expanded:text-ink"
            >
              <Icon name="more" size={18} />
            </button>
          </Tooltip>
          {open && (
            <div ref={panel} id={panelId} data-list-menu className="absolute top-11 right-0 z-20 min-w-56 rounded-control border border-line bg-surface p-1 text-sm shadow-lg">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  onMarkAllRead();
                }}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-[4px] px-3 text-left hover:bg-hover"
              >
                <Icon name="opened" size={18} />
                {t("list.markAllRead")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Under the toolbar when every loaded row is selected and the view has more (Gmail): offer the whole view, or say it is chosen. */
function SelectBanner({ state, loaded, total, viewName, onAll, onClear }: { state: "page" | "view"; loaded: number; total: number | undefined; viewName: string; onAll: () => void; onClear: () => void }) {
  const { t, tn, locale } = useT();
  const n = (x: number) => x.toLocaleString(locale);
  return (
    <div role="status" data-select-banner className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 border-t border-line bg-notice px-4 py-1.5 text-center text-sm md:px-5">
      {state === "page" ? (
        <>
          <span className="text-muted">{tn("list.pageSelected", loaded, { n: n(loaded) })}</span>
          <button type="button" onClick={onAll} className="-my-1 min-h-11 font-semibold underline underline-offset-4">
            {total === undefined ? t("list.selectAllInViewPending", { view: viewName }) : tn("list.selectAllInView", total, { n: n(total), view: viewName })}
          </button>
        </>
      ) : (
        <>
          <span>{tn("list.allSelected", total ?? 0, { n: n(total ?? 0), view: viewName })}</span>
          <button type="button" onClick={onClear} className="-my-1 min-h-11 font-semibold underline underline-offset-4">
            {t("list.clearSelection")}
          </button>
        </>
      )}
    </div>
  );
}

/**
 * Above a Trash list that has rows (TASK-023-1, like Gmail's "Empty Trash now"): how many messages Trash holds and a
 * button that empties the Trash of the scope after a confirm, one mailbox's with `mailboxId`, every one in All inboxes.
 * The count is Trash's `totalCount` (messages): `GET /views` in All inboxes, the mailbox's Trash folder otherwise; until
 * it is known the texts go without it.
 */
function EmptyTrashBar({ mailboxId, domain, address, several, onEmptied }: { mailboxId: string | undefined; domain: string | undefined; address: string | undefined; several: boolean; onEmptied: () => boolean }) {
  const { t, tn } = useT();
  const ask = useConfirm((s) => s.ask);
  const empty = useEmptyTrash();
  // A domain group (TASK-035-2): its mailboxes' Trash counts summed, its mailboxes' rows go at once.
  const inScope = useScopeMailboxes({ mailboxId, domain });
  const ids = inScope.map((m) => m.id);
  const count = useScopeCounts({ mailboxId, domain }, ids)?.find((c) => c.view === "trash")?.totalCount;
  // "All mailboxes" only where the user has several (one mailbox: its Trash is simply Trash).
  const across = !mailboxId && !domain && several;
  const open = () =>
    ask({
      title: address ? t("trash.empty.titleMailbox", { address }) : domain ? t("trash.empty.titleDomain", { domain }) : t(across ? "trash.empty.titleAll" : "trash.empty.titlePlain"),
      body: count ? tn("trash.empty.bodyCount", count) : t("trash.empty.body"),
      confirmLabel: t("trash.empty"),
      onConfirm: () => {
        const advanced = onEmptied();
        empty({ mailboxId, domain }, mailboxId || domain ? ids : undefined);
        // The button goes with the rows; focus goes to the list title, never to <body>.
        if (!advanced) requestAnimationFrame(() => document.getElementById("list-title")?.focus());
      },
    });
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line bg-notice px-4 py-1.5 text-sm md:px-5">
      {count ? <p className="text-muted">{tn(across ? "trash.countAll" : "trash.count", count)}</p> : <span />}
      {/* 44 px tall hit area through padding; the negative margin keeps the bar as tall as before. */}
      <button type="button" onClick={open} className="-my-0.5 min-h-11 min-w-11 font-semibold underline underline-offset-4">
        {t("trash.empty")}
      </button>
    </div>
  );
}

/** Search results (TASK-020): their own cache key (under "threads", so live changes and actions refresh them). */
const SEARCH_KEY = ["threads", "search"] as const;
export const SEARCH_LIST = { key: SEARCH_KEY, stays: staysInSearch, counts: false };
/**
 * The results' actions (TASK-080): a search in a view acts as that view's rows (its delete, spam, star and moves) and
 * loses a row as the view would; a search of every folder acts as the Inbox's (ADR-043). `scoped` null = every folder.
 */
export function searchActions(scoped: View | null): { view: View; list: typeof SEARCH_LIST; stays: (a: ThreadAction) => boolean } {
  if (!scoped) return { view: "inbox", list: SEARCH_LIST, stays: staysInSearch };
  const stays = (a: ThreadAction) => staysInView(scoped, a);
  return { view: scoped, list: { key: SEARCH_KEY, stays, counts: false }, stays };
}

/**
 * `barSlot`: where the bulk bar renders (over the list header), so selecting never moves the rows. `search` (not
 * null): the list shows the results of this query instead of the view, found in the view only unless `searchAll`
 * (TASK-080); rows offer the view's actions, or the Inbox's for a search of every folder.
 */
export function ThreadList({ view, mailboxId, domain, folderId, barSlot, openId, openMessageId, search = null, searchAll = false, onRemove = () => false, onClose = () => undefined }: { view: View; mailboxId: string | undefined; domain?: string | undefined; /** `view` folder (TASK-067). */ folderId?: string | undefined; barSlot: HTMLElement | null; openId: string | undefined; openMessageId?: string | undefined; search?: string | null; searchAll?: boolean; onRemove?: OnRemove; onClose?: () => void }) {
  const searching = search !== null;
  // The view a search is limited to (TASK-080); null = not searching, or searching every folder.
  const scoped: View | null = searching && !searchAll ? view : null;
  const hrefFor = (id: string, message?: string) => listHref({ view, mailboxId, domain, folder: folderId, q: search, all: searchAll, thread: id, message });
  // The scope's cache key: a user folder (TASK-067), one mailbox, a domain group (`@domain`, TASK-035-2) or all.
  const scopeKey = view === "folder" && folderId ? `folder:${folderId}` : (mailboxId ?? (domain ? `@${domain}` : "all"));
  const { t, tn, locale } = useT();
  const api = useApi();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Every thread of the view, chosen in the banner (TASK-045): the rows show selected, only read/unread act (by scope).
  const [allInView, setAllInView] = useState<AllInView | null>(null);
  /** Any change of the selection by the user leaves "the whole view". */
  const choose = (s: Set<string>) => {
    setAllInView(null);
    if (s.size) setSwiped(null);
    setSelected(s);
  };
  // The last row clicked, ticked or moved to without Shift: Shift-click and Shift+↑/↓ select from it (TASK-015c). A new
  // scope remounts the list (see MailShell's key), so it starts empty with the selection.
  const anchor = useRef<string | null>(null);
  // The one row swiped open (TASK-062). A tap anywhere else, a scroll, or a selection closes it.
  const [swiped, setSwiped] = useState<string | null>(null);
  useEffect(() => {
    if (!swiped) return;
    const outside = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(`li[data-thread-id="${CSS.escape(swiped)}"]`)) setSwiped(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [swiped]);
  // Conversations expanded into their messages (TASK-051), remembered for the session; the message whose sub-row link is
  // the list's Tab stop (like a row's link, `active` below).
  const expandedIds = useExpanded((s) => s.ids);
  const [activeSub, setActiveSub] = useState<string | null>(null);
  useEffect(() => useExpanded.getState().hydrate(), []);
  // A message opened by its address (reload, a shared link, Back) shows under its conversation.
  useEffect(() => {
    if (openId && openMessageId) useExpanded.getState().set(openId, true);
  }, [openId, openMessageId]);
  const blank = searching && !search.trim();
  const query = useInfiniteQuery({
    queryKey: searching ? [...SEARCH_KEY, scopeKey, scoped ?? "all", search] : ["threads", view, scopeKey],
    queryFn: ({ pageParam }) =>
      searching
        ? api.search({ q: search, mailboxId, domain, ...(scoped ? { view: scoped, folderId } : {}), cursor: pageParam, tz: browserTimeZone() })
        : api.threads({ view, mailboxId, domain, folderId, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !blank,
    // While the next query's results load, the previous ones stay (no flash of "Loading" on every keystroke).
    ...(searching ? { placeholderData: keepPreviousData } : {}),
  });
  // Reply reminders (TASK-064): only in the Inbox itself (not Unread, not search); a failure just shows none.
  const nudging = view === "inbox" && !searching;
  const nudgeQuery = useQuery({ queryKey: nudgesKey(scopeKey), queryFn: () => api.nudges({ mailboxId, domain }), enabled: nudging, retry: false });
  const nudges = useMemo(() => (nudging ? (nudgeQuery.data ?? []) : []), [nudging, nudgeQuery.data]);
  const userId = useQuery({ queryKey: ["me"], queryFn: () => api.me() }).data?.user.id;
  const loadBar = useNudgesBar((s) => s.load);
  const barExpanded = useNudgesBar((s) => s.expanded);
  const toggleBar = useNudgesBar((s) => s.toggle);
  useEffect(() => {
    if (userId) loadBar(userId);
  }, [userId, loadBar]);
  const lastReminderId = nudges.length ? (nudges[nudges.length - 1]?.thread.id ?? null) : null;
  const nudgeOf = useMemo(() => new Map(nudges.map((n) => [n.thread.id, n])), [nudges]);
  // Results of every folder act like the Inbox's rows, but only Trash and Spam take a thread out of them (ADR-043);
  // results in a view act like that view's rows (TASK-080).
  const results = useMemo(() => (searching ? searchActions(scoped) : null), [searching, scoped]);
  const actionView: View = results?.view ?? view;
  const act = useThreadAction(actionView, results?.list);
  // Snooze (TASK-059): not on search results (they are not a view the snooze takes a thread out of).
  const snooze = useSnooze(actionView);
  const snoozeView: View = searching && !scoped ? "starred" : actionView;
  const words = useMemo(() => (searching ? matchWords(search) : []), [searching, search]);
  const stays = results?.stays ?? ((a: ThreadAction) => staysInView(view, a));
  // The Unread view also lists what was read in it since the user came (ADR-041, TASK-034b); cleared when the view is
  // left. What the server stops listing is checked (read here or elsewhere: stays; moved out or deleted: goes).
  const kept = useKept((s) => s.rows);
  const clearKept = useKept((s) => s.clear);
  const queryClient = useQueryClient();
  useEffect(() => clearKept, [clearKept]);
  const sticky = view === "unread" && !searching;
  const { dataUpdatedAt, isFetching } = query;
  useEffect(() => {
    // Not while an action runs (its optimistic rows are not the server's) or a fetch is under way.
    if (!sticky || isFetching || !query.data || queryClient.isMutating() > 0) return;
    const check = (id: string) =>
      queryClient.fetchQuery({ queryKey: ["thread", id], queryFn: () => api.thread(id), staleTime: 10_000 }).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      });
    void reconcile(query.data.pages.flatMap((p) => p.items), !query.hasNextPage, check);
  }, [sticky, dataUpdatedAt, isFetching]);
  // A tab hidden for a long time comes back settled (the read rows go, the server's list shows).
  useEffect(() => {
    if (!sticky) return;
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt !== null && Date.now() - hiddenAt > SETTLE_AFTER_HIDDEN_MS) {
        hiddenAt = null;
        settleUnread(queryClient);
      } else hiddenAt = null;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [sticky, queryClient]);
  const items = useMemo(() => {
    const loaded = query.data?.pages.flatMap((p) => p.items) ?? [];
    return withNudges(sticky ? withKept(loaded, kept, !query.hasNextPage) : loaded, nudges, barExpanded);
  }, [query.data, query.hasNextPage, kept, sticky, nudges, barExpanded]);
  const { list: mailboxes, byId } = useMailboxes();
  const cues = !mailboxId && mailboxes.length > 1;
  // In a domain group the header names the domain: the chips show the local part, as the sidebar rows do (TASK-035-2,
  // design review); the full address stays in the accessible name and the tooltip.
  const chip = (id: string) => {
    const m = byId.get(id);
    return m && domain ? { ...m, label: localPartOf(m.address) } : m;
  };

  // Threads that left the list (an action, a refetch) leave the selection too.
  useEffect(() => {
    const visible = new Set(items.map((th) => th.id));
    setSelected((prev) => ([...prev].every((id) => visible.has(id)) ? prev : new Set([...prev].filter((id) => visible.has(id)))));
  }, [items]);
  const current = useMemo(() => (allInView ? new Set(items.map((th) => th.id)) : selected), [allInView, items, selected]);

  // The order the shell's advance reads (TASK-035-1): the rows as shown, top to bottom; nothing once the list is gone.
  const setOrder = useListOrder((s) => s.setIds);
  useEffect(() => setOrder(items.map((th) => th.id)), [items, setOrder]);
  useEffect(() => () => setOrder([]), [setOrder]);
  // After an advance, keyboard focus goes to the next thread's row once it is shown (a single pane shows the list
  // only after the conversation closed), or to the list title when nothing is left; never to <body>.
  const focus = useListOrder((s) => s.focus);
  const setFocus = useListOrder((s) => s.setFocus);
  useEffect(() => {
    if (!focus) return;
    // `msg:<thread>:<message>` (closing a conversation that shows one message): its sub-row, else the thread's row.
    const [, tid = "", mid = ""] = focus.startsWith("msg:") ? focus.split(":") : [];
    const el =
      focus === "title"
        ? document.getElementById("list-title")
        : tid
          ? (document.querySelector<HTMLElement>(`li[data-message-id="${CSS.escape(mid)}"] > a`) ?? document.querySelector<HTMLElement>(`li[data-thread-id="${CSS.escape(tid)}"] input`))
          : document.querySelector<HTMLElement>(`li[data-thread-id="${CSS.escape(focus)}"] input`);
    if (!el || !el.getClientRects().length) return;
    el.focus();
    setFocus(null);
  }, [focus, setFocus, openId, items]);

  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;

  // The row whose link is in the Tab order: the one last focused (any of its controls), else the open one, else the first.
  const [active, setActive] = useState<string | null>(null);
  const roving = (active && items.some((th) => th.id === active) ? active : undefined) ?? (openId && items.some((th) => th.id === openId) ? openId : items[0]?.id);
  const listEl = useRef<HTMLUListElement>(null);
  // A sub-row that left the list (collapsed, or the message is gone) is no Tab stop any more.
  useEffect(() => {
    if (activeSub && !listEl.current?.querySelector(`li[data-message-id="${CSS.escape(activeSub)}"]`)) setActiveSub(null);
  });
  const toggleExpanded = (id: string) => {
    const open = !useExpanded.getState().ids.has(id);
    useExpanded.getState().set(id, open);
    if (!open && listEl.current?.querySelector(`li[data-parent-thread="${CSS.escape(id)}"][data-message-id="${CSS.escape(activeSub ?? "")}"]`)) setActiveSub(null);
  };
  // Rows loaded when the keys reached the end of the list: the next page is asked for until more rows are there (a
  // refetch after an action may be running at that moment, and the sentinel may sit just below the scrolled row).
  const [wantMore, setWantMore] = useState(0);
  const fetching = query.isFetching;
  useEffect(() => {
    if (!wantMore) return;
    if (items.length > wantMore || !hasNextPage || isFetchNextPageError) setWantMore(0);
    else if (!fetching) void fetchNextPage();
  }, [wantMore, items.length, hasNextPage, isFetchNextPageError, fetching, fetchNextPage]);
  const router = useRouter();
  // The keys read the current render's values through a ref, so the listener is added once.
  const confirmFinal = useConfirmFinal();
  // Drag to a sidebar folder (TASK-072): the same moves as "Premakni v" (a user folder) and the bulk bar (a role folder).
  const moveToFolder = useMoveToFolder();
  const finePointer = useFinePointer();
  const keys = useRef({ items, openId, openMessageId, selected: current, act, stays, onRemove, onClose, hrefFor, actionView, router, hasNextPage, setSelected: choose, confirmFinal, allInView, moveToFolder });
  keys.current = { items, openId, openMessageId, selected: current, act, stays, onRemove, onClose, hrefFor, actionView, router, hasNextPage, setSelected: choose, confirmFinal, allInView, moveToFolder };
  // A row dragged by a mouse: the whole selection when the row is part of it, else the row alone (a "select all in view"
  // banner covers rows not loaded, so it does not widen a drag). The drop runs what the buttons run, from the latest render.
  const folderMoves = canMoveToFolder(actionView);
  const dragEnabled = finePointer && !blank && canDragFrom(actionView, folderMoves);
  const startDrag = (th: ThreadSummary, e: React.DragEvent) => {
    // Typing or ticking in a row is not a drag.
    if ((e.target as HTMLElement).closest("input, textarea, button")) return e.preventDefault();
    const k = keys.current;
    const chosen = !k.allInView && k.selected.has(th.id) ? k.items.filter((x) => k.selected.has(x.id)) : [th];
    const ids = chosen.map((x) => x.id);
    const session: DragSession = {
      ids,
      mailboxIds: [...new Set(chosen.map((x) => x.mailboxId))],
      view: k.actionView,
      folderId: k.actionView === "folder" ? folderId : undefined,
      folderMoves,
      perform: (target) => {
        const now = keys.current;
        const gone = new Set(ids);
        // The rows leave the list as with the buttons: the open conversation moving on to the next one first.
        const leave = (stays: boolean) => !stays && now.onRemove(ids);
        if (target.kind === "folder") {
          leave(now.stays("trash"));
          void now.moveToFolder(ids, target.folder);
        } else {
          const action = roleDropAction(now.actionView, target.view);
          if (!action) return;
          leave(now.stays(action));
          now.act(ids, action, { undoable: true });
        }
        if (!now.allInView) now.setSelected(new Set([...now.selected].filter((id) => !gone.has(id))));
      },
    };
    beginDrag(e, session, tn("drag.count", ids.length));
  };
  // Keys move the selection at once (focus, `active`); the URL follows through one navigation at a time (TASK-040c): while a
  // replace is in flight only the latest wanted address is kept, and it is sent when the URL has caught up. Several quick
  // replaces would otherwise resolve out of order under a slow network and leave the URL on a row that is not the last key's.
  const nav = useRef<{ wanted: string | null; inflight: string | null; timer: ReturnType<typeof setTimeout> | undefined }>({ wanted: null, inflight: null, timer: undefined });
  const pumpNav = useRef<() => void>(() => undefined);
  const settleNav = useRef<() => void>(() => undefined);
  pumpNav.current = () => {
    const n = nav.current;
    const target = n.wanted;
    if (target === null || n.inflight !== null) return;
    n.wanted = null;
    const k = keys.current;
    if (k.openId && target === k.hrefFor(k.openId, k.openMessageId)) {
      // The last key is back on what the URL shows: nothing to send; the open thread takes the "advanced" mark away itself.
      if (useListOrder.getState().advanced === k.openId) useListOrder.getState().setAdvanced(null);
      return;
    }
    n.inflight = target;
    // A navigation that never lands (aborted, same address) must not block the keys: give up on it after a while.
    n.timer = setTimeout(() => settleNav.current(), 3000);
    k.router.replace(target);
  };
  settleNav.current = () => {
    const n = nav.current;
    clearTimeout(n.timer);
    n.inflight = null;
    pumpNav.current();
  };
  useEffect(() => {
    if (nav.current.inflight !== null) settleNav.current();
  }, [openId, openMessageId]);
  useEffect(() => () => clearTimeout(nav.current.timer), []);
  useEffect(() => {
    // TASK-021b: ↑/↓ Home/End move through the rows (side by side the reading pane follows), Backspace/Delete move to
    // Trash (the selection, else the focused row, else the open thread), Escape closes the open conversation (TASK-051),
    // →/← expand and collapse a conversation into its messages (↑/↓ step through them).
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      const modal = !!document.querySelector("dialog[open], [aria-modal=true]");
      const focused = document.activeElement as HTMLElement | null;
      const where = whereIs(focused);
      const sideBySide = window.matchMedia(SIDE_BY_SIDE).matches;
      // Side by side the conversation closes from anywhere that is not typing, a dialog or the composer, also from the
      // sidebar or the header (`elsewhere` for the other keys); a menu or field that uses Escape has handled it already.
      const key = listKey(e, where === "elsewhere" && sideBySide && e.key === "Escape" ? "scope" : where, modal);
      if (!key) return;
      const rowOf = (id: string) => listEl.current?.querySelector<HTMLElement>(`li[data-thread-id="${CSS.escape(id)}"]`) ?? null;
      // The row of the focused control: a conversation's row or one of its messages' sub-rows (TASK-051).
      const focusedLi = focused && listEl.current?.contains(focused) ? focused.closest<HTMLElement>("li[data-thread-id], li[data-sub-row]") : null;
      const focusedSub = focusedLi?.matches("li[data-sub-row]") ? focusedLi : null;
      const focusedRow = focusedLi?.dataset.threadId ?? focusedLi?.dataset.parentThread;
      /** Focus a row's link and, side by side, let the reading pane follow (it shows that conversation or message). */
      const goTo = (li: HTMLElement) => {
        const link = li.querySelector<HTMLElement>(":scope > a");
        if (!link || !link.getClientRects().length) return false;
        const id = li.dataset.threadId ?? li.dataset.parentThread!;
        const message = li.dataset.messageId;
        setActive(id);
        setActiveSub(message ?? null);
        anchor.current = id;
        link.focus({ preventScroll: true });
        li.scrollIntoView({ block: "nearest" });
        if (sideBySide) {
          // Like Outlook: the reading pane follows; focus stays on the row (the view does not take it), and Back leaves
          // the list instead of stepping through every thread passed. The URL is updated through `nav` (latest key wins).
          const href = k.hrefFor(id, message);
          if (!(k.openId && href === k.hrefFor(k.openId, k.openMessageId)) || nav.current.inflight !== null) useListOrder.getState().setAdvanced(id);
          nav.current.wanted = href;
          pumpNav.current();
        }
        return true;
      };
      if (key === "close") {
        // The list stays; the row of the closed conversation (or message) keeps focus. The list's own Escape handlers ran first.
        if (!k.openId) return;
        e.preventDefault();
        useListOrder.getState().setFocus(closeFocus(k.openId, k.openMessageId));
        k.onClose();
        return;
      }
      if (key === "expand" || key === "collapse") {
        if (!focusedLi || !focusedRow) return;
        const th = k.items.find((x) => x.id === focusedRow);
        if (!th) return;
        const isExpanded = useExpanded.getState().ids.has(focusedRow);
        if (key === "expand") {
          if (focusedSub || !expandable(th.messageCount)) return;
          e.preventDefault();
          if (!isExpanded) useExpanded.getState().set(focusedRow, true);
          else {
            // Already open: on into its first (newest) message.
            const first = listEl.current?.querySelector<HTMLElement>(`li[data-sub-row][data-parent-thread="${CSS.escape(focusedRow)}"]`);
            if (first) goTo(first);
          }
          return;
        }
        if (focusedSub) {
          // From a message back to its conversation's row.
          const parent = rowOf(focusedRow);
          if (parent && goTo(parent)) e.preventDefault();
        } else if (isExpanded) {
          e.preventDefault();
          useExpanded.getState().set(focusedRow, false);
        }
        return;
      }
      if (key === "trash") {
        // In Trash, Delete forever stays behind its button and confirmation. In Drafts the keys discard the drafts
        // (TASK-018h), after the same kind of confirmation.
        const action = deleteAction(k.actionView);
        // The whole view selected (TASK-045): only read and unread act on it; the keys do nothing rather than trash the
        // loaded rows alone.
        if (action === "deleteForever" || k.stays(action) || k.allInView) return;
        const final = isFinal(action);
        e.preventDefault();
        if (k.selected.size) {
          const ids = [...k.selected];
          const run = () => {
            const advanced = k.onRemove(ids);
            k.act(ids, action, { undoable: !final });
            k.setSelected(new Set());
            if (!advanced) requestAnimationFrame(() => document.getElementById("list-title")?.focus());
          };
          if (final) k.confirmFinal(action, k.items.filter((th) => k.selected.has(th.id)), run);
          else run();
        } else {
          const id = focusedRow ?? k.openId;
          const th = id ? k.items.find((x) => x.id === id) : undefined;
          if (!id || (final && !th)) return;
          const run = () => {
            const li = rowOf(id);
            if (!k.onRemove([id]) && li) focusAfterRemoval(li);
            k.act([id], action, { undoable: !final });
          };
          if (final) k.confirmFinal(action, [th!], run);
          else run();
        }
        return;
      }
      if (key === "star") {
        // The focused row, else the open thread; not where starring is not offered (Trash, Junk).
        if (!canStar(k.actionView)) return;
        // On a conversation's message (TASK-082): that one message, as its star button.
        const messageStar = focusedSub?.querySelector<HTMLButtonElement>("button[data-message-star]");
        if (messageStar) {
          e.preventDefault();
          messageStar.click();
          return;
        }
        const id = focusedRow ?? k.openId;
        const th = id ? k.items.find((x) => x.id === id) : undefined;
        if (!th) return;
        e.preventDefault();
        const action: ThreadAction = th.flagged ? "unstar" : "star";
        const li = rowOf(th.id);
        if (!k.stays(action) && !k.onRemove([th.id]) && li) focusAfterRemoval(li);
        k.act([th.id], action, { undoable: true });
        return;
      }
      if (key === "spam") {
        // TASK-070 (Gmail's "!"): Report spam, in Junk Not spam; where the bulk bar offers neither (Archive, Trash,
        // Drafts) the key does nothing. The selection, else the focused row, else the open thread (as Delete).
        const action = spamAction(k.actionView);
        if (!action || k.allInView) return;
        const ids = k.selected.size ? [...k.selected] : [focusedRow ?? k.openId].filter((x): x is string => !!x && k.items.some((th) => th.id === x));
        if (!ids.length) return;
        e.preventDefault();
        const li = ids.length === 1 ? rowOf(ids[0]!) : null;
        if (!k.stays(action) && !k.onRemove(ids) && li) focusAfterRemoval(li);
        k.act(ids, action, { undoable: true });
        if (k.selected.size) k.setSelected(new Set());
        return;
      }
      if (key === "toggle") {
        // Space on a row's link (a checkbox or button toggles itself; elsewhere it scrolls).
        if (!focusedRow || focused?.tagName !== "A" || focused.parentElement !== rowOf(focusedRow)) return;
        e.preventDefault();
        k.setSelected(toggleOne(k.selected, focusedRow));
        anchor.current = focusedRow;
        return;
      }
      // The arrows need the list on screen: a single pane with a conversation open hides it.
      const extend = key === "extendUp" || key === "extendDown";
      // Shift+arrows work from the list or <body>, not from the reading pane's own controls.
      if (extend && !focusedRow && where !== "page") return;
      const ids = k.items.map((th) => th.id);
      if (!extend) {
        // ↑/↓ Home/End walk the rows as shown, an expanded conversation's messages included (TASK-051).
        const flat = [...(listEl.current?.querySelectorAll<HTMLElement>("li[data-thread-id], li[data-sub-row]") ?? [])];
        const current =
          focusedLi ??
          (k.openMessageId ? flat.find((li) => li.dataset.messageId === k.openMessageId) : undefined) ??
          (k.openId ? flat.find((li) => li.dataset.threadId === k.openId) : undefined);
        const to = moveTo(key as "up" | "down" | "first" | "last", current ? flat.indexOf(current) : -1, flat.length);
        const li = to === null ? undefined : flat[to];
        if (!li || !li.querySelector(":scope > a")?.getClientRects().length) return;
        e.preventDefault();
        goTo(li);
        const at = ids.indexOf(li.dataset.threadId ?? li.dataset.parentThread ?? "");
        if (nearEnd(at, ids.length) && k.hasNextPage) setWantMore(ids.length);
        return;
      }
      const from = ids.indexOf(focusedRow ?? k.openId ?? "");
      const at = moveTo(key === "extendUp" ? "up" : "down", from, ids.length);
      if (at === null) return;
      const id = ids[at]!;
      const li = rowOf(id);
      const link = li?.querySelector<HTMLElement>(":scope > a");
      if (!li || !link || !link.getClientRects().length) return;
      e.preventDefault();
      setActive(id);
      setActiveSub(null);
      // Shift+↑/↓: the selection follows focus from the anchor; the reading pane stays on its thread (Outlook).
      const start = ids[from] ?? id;
      const base = anchor.current !== null && ids.includes(anchor.current) ? anchor.current : start;
      anchor.current = base;
      k.setSelected(extendSelect(k.selected, ids, base, start, id));
      link.focus({ preventScroll: true });
      li.scrollIntoView({ block: "nearest" });
      if (nearEnd(at, ids.length) && k.hasNextPage) setWantMore(ids.length);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // Select all (TASK-045): the header checkbox, the banner, the whole view's count (asked for once the banner offers it,
  // and by "Mark all as read"; under "threads", so every change to mail refreshes it) and the scope action.
  const check = headerCheck(items.map((th) => th.id), current, allInView !== null);
  const banner = bannerState({ loaded: items.length, selected: items.filter((th) => current.has(th.id)).length, hasMore: !!hasNextPage, allInView: allInView !== null, searching });
  const countKey = ["threads", "count", view, scopeKey];
  const countView = () => api.threadCount({ view, mailboxId, domain, folderId });
  const viewCount = useQuery({ queryKey: countKey, queryFn: countView, enabled: banner === "page" });
  const runView = useViewAction(view, { mailboxId, domain, folderId });
  const ask = useConfirm((s) => s.ask);
  const toast = useToast();
  const viewName = t(`view.${view}`);
  /** Read/unread on the whole view, after a confirm that shows the count when it is more than a page. */
  const confirmView = (action: ViewAction, n: number, asOf: string, done?: () => void) => {
    const go = () => {
      runView(action, asOf);
      done?.();
    };
    if (!needsConfirm(n)) return go();
    const kind = action === "markRead" ? "read" : "unread";
    ask({ title: tn(`markAll.${kind}.title`, n, { n: n.toLocaleString(locale), view: viewName }), body: t(`markAll.${kind}.body`), confirmLabel: t(`action.${action}`), tone: "plain", onConfirm: go });
  };
  const markAllRead = () =>
    void queryClient
      .fetchQuery({ queryKey: countKey, queryFn: countView, staleTime: 0 })
      .then((c) => confirmView("markRead", c.unreadThreads, c.asOf))
      .catch(() => toast.show({ message: t("toast.failed"), error: true }));
  const onViewAction = (action: ViewAction) => {
    if (!allInView) return;
    confirmView(action, allInView.total, allInView.asOf, () => {
      choose(new Set());
      requestAnimationFrame(() => document.getElementById("list-title")?.focus());
    });
  };
  // As before TASK-045 and as a native checkbox: a mixed box selects every loaded row; a ticked one clears.
  const onCheck = () => choose(check.checked ? new Set() : new Set(items.map((th) => th.id)));

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || isFetchNextPageError) return; // after a failed page, only the retry button loads more
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  if (blank)
    return (
      <SearchState title={t("search.emptyTitle")}>
        <p className="mt-1.5">{t("search.emptyHint")}</p>
        <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[15px]">
          {OPERATORS.map((op) => (
            <div key={op} className="contents">
              <dt className="font-semibold whitespace-nowrap text-ink">{t(`search.op.${op}.example`)}</dt>
              <dd>{t(`search.op.${op}`)}</dd>
            </div>
          ))}
        </dl>
      </SearchState>
    );
  if (query.isPending) return <p className="border-t border-line px-5 py-6 text-muted">{t("list.loading")}</p>;
  // A failed background refetch or next page keeps the rows; only a list that never loaded shows the full error.
  if (query.isError && !query.data)
    return (
      <div role="alert" className="border-t border-line px-5 py-6">
        <p className="text-danger">{t("shell.loadError")}</p>
        <button type="button" className="mt-2 font-semibold underline underline-offset-4" onClick={() => void query.refetch()}>
          {t("shell.retry")}
        </button>
      </div>
    );
  if (!items.length)
    return searching ? (
      <SearchState live title={t("search.noResults")}>
        {scoped ? (
          // TASK-080: nothing in the open view; the same words in every folder are a click away.
          <>
            <p className="mt-1.5">{t("search.noResultsInViewHint")}</p>
            <Link href={listHref({ view, mailboxId, domain, folder: folderId, q: search, all: true })} replace className="mt-3 inline-block font-semibold text-ink underline underline-offset-4">
              {t("search.everywhere")}
            </Link>
          </>
        ) : (
          <>
            <p className="mt-1.5">{t("search.noResultsHint")}</p>
            {!/(^|\s)in:(trash|spam)(\s|$)/i.test(search) && (
              <Link href={listHref({ view, mailboxId, domain, folder: folderId, q: `${search.trim()} in:trash`, all: true })} className="mt-3 inline-block font-semibold text-ink underline underline-offset-4">
                {t("search.inTrash")}
              </Link>
            )}
          </>
        )}
      </SearchState>
    ) : (
      <p className="border-t border-line px-5 py-10 text-center text-muted">{t(view === "snoozed" && !searching ? "snooze.empty" : "list.empty")}</p>
    );

  // Date sections (TASK-079): a header where the section changes. Not over the reply reminders pinned on top, and not
  // in Snoozed, which is sorted by when a conversation comes back.
  const pinned = barExpanded ? nudges.length : 0;
  const sections: (DateGroup | null)[] = [];
  if (view !== "snoozed") {
    const now = new Date();
    let last: DateGroup | null = null;
    items.forEach((th, i) => {
      const g = i < pinned ? null : dateGroup(th.lastMessageAt, now);
      sections.push(g && g !== last ? g : null);
      if (g) last = g;
    });
  }
  const pick = (id: string, kind: "toggle" | "range") => {
    if (kind === "toggle") {
      choose(toggleOne(current, id));
      anchor.current = id;
      return;
    }
    const r = rangeSelect(current, items.map((th) => th.id), anchor.current, id);
    choose(r.selected);
    anchor.current = r.anchor;
    window.getSelection()?.removeAllRanges();
  };
  return (
    <div onScroll={() => swiped && setSwiped(null)} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(7rem+var(--dt-hint-space,0px))] md:pb-[calc(1.5rem+var(--dt-hint-space,0px))]">
      {current.size > 0 && barSlot && createPortal(<BulkBar view={actionView} snoozeView={snoozeView} snooze={snooze} items={items} selected={current} setSelected={choose} act={act} stays={stays} onRemove={onRemove} allInView={allInView} onViewAction={onViewAction} />, barSlot)}
      <ListToolbar check={check} onCheck={onCheck} onMarkAllRead={searching ? null : markAllRead} />
      {banner !== "none" && (
        <SelectBanner
          state={banner}
          loaded={items.length}
          total={allInView?.total ?? viewCount.data?.threads}
          viewName={viewName}
          onAll={() => {
            // Until the count is in, the click asks for it (the banner's number follows).
            const pick = (c: { threads: number; asOf: string }) => setAllInView({ total: c.threads, asOf: c.asOf });
            if (viewCount.data) pick(viewCount.data);
            else void viewCount.refetch().then((r) => r.data && pick(r.data));
          }}
          onClear={() => choose(new Set())}
        />
      )}
      {view === "trash" && !searching && <EmptyTrashBar mailboxId={mailboxId} domain={domain} address={mailboxId ? byId.get(mailboxId)?.address : undefined} several={mailboxes.length > 1} onEmptied={() => onRemove(items.map((th) => th.id))} />}
      <ul ref={listEl} onFocus={(e) => {
        const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-thread-id], li[data-sub-row]");
        setActive(li?.dataset.threadId ?? li?.dataset.parentThread ?? null);
        setActiveSub(li?.dataset.messageId ?? null);
      }} aria-label={searching ? t("search.title") : t(`view.${view}`)} aria-busy={query.isPlaceholderData || undefined} className={`border-b border-line ${query.isPlaceholderData ? "opacity-60" : ""}`}>
        {nudges.length > 0 && <NudgesBar nudges={nudges} expanded={barExpanded} onToggle={toggleBar} />}
        {items.map((th, i) => {
          const header = sections[i];
          const canExpand = expandable(th.messageCount);
          const expanded = canExpand && expandedIds.has(th.id);
          // One message of the open conversation shown under its row: that sub-row carries the mark, not the row.
          const messageOpen = expanded && th.id === openId && !!openMessageId;
          return (
            <Fragment key={th.id}>
              {header && <DateHeader group={header} />}
              <Row onDragStart={dragEnabled ? (e) => startDrag(th, e) : undefined} snooze={snooze} snoozeView={snoozeView} swipeOpen={swiped === th.id} onSwipe={(open) => setSwiped(open ? th.id : swiped === th.id ? null : swiped)} roving={th.id === roving && !activeSub} th={th} words={words} mailbox={cues ? chip(th.mailboxId) : undefined} view={actionView} act={act} stays={stays} onRemove={onRemove} href={hrefFor(th.id)} open={th.id === openId && !messageOpen} selected={current.has(th.id)} selecting={current.size > 0} onPick={(kind) => pick(th.id, kind)} expanded={expanded} onToggle={canExpand ? () => toggleExpanded(th.id) : undefined} nudge={nudgeOf.get(th.id)} />
              {expanded && <SubRows th={th} hrefFor={hrefFor} openMessageId={openMessageId} openThread={th.id === openId} activeSub={activeSub} starrable={canStar(actionView)} />}
              {barExpanded && th.id === lastReminderId && <li aria-hidden data-nudges-end className="h-3 border-t border-line bg-paper" />}
            </Fragment>
          );
        })}
      </ul>
      <div ref={sentinel} />
      {isFetchNextPageError && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-3 p-4 text-sm">
          <span className="text-danger">{t("shell.loadError")}</span>
          <button type="button" onClick={() => void fetchNextPage()} className="min-h-10 font-semibold underline underline-offset-4">
            {t("shell.retry")}
          </button>
        </div>
      )}
      {hasNextPage && !isFetchNextPageError && (
        <div className="flex justify-center p-4">
          <button type="button" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()} className="min-h-10 rounded-control px-4 font-semibold underline underline-offset-4 disabled:opacity-60">
            {isFetchingNextPage ? t("list.loading") : t("list.loadMore")}
          </button>
        </div>
      )}
    </div>
  );
}
