"use client";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { create } from "zustand";
import type { Folder, ThreadAction, View } from "./api";
import { actionsFor } from "./thread-actions";

// Drag one or more conversations from the list onto a folder in the sidebar (TASK-072). Native HTML5 drag and drop; the
// move itself is the existing path ("Premakni v": `useMoveToFolder`; a role folder: `useThreadAction`), so the toast with
// "Razveljavi", the rows leaving the list and the write-back are the same. This file holds the rules and the shared drag
// state; ThreadList starts a drag, the sidebar's rows accept it.

/** The role folders a drop can name: the sidebar views whose action exists (Prejeto, Arhiv, Koš, Neželeno). */
export const DROP_VIEWS = ["inbox", "archive", "trash", "junk"] as const;
export type DropView = (typeof DROP_VIEWS)[number];

export type DropTarget = { kind: "role"; view: DropView } | { kind: "folder"; folder: Pick<Folder, "id" | "name" | "mailboxId"> };

/** What a drag in progress carries: the conversations, where they come from, and what a drop on a target does. */
export interface DragSession {
  ids: string[];
  /** The distinct mailboxes of the dragged conversations (several in the unified inbox). */
  mailboxIds: string[];
  /** The list's action view and, in a user folder's page, its folder. */
  view: View;
  folderId: string | undefined;
  /** "Premakni v" is offered for this list (not Drafts, Trash, Junk). */
  folderMoves: boolean;
  perform(target: DropTarget): void;
}

const ROLE_ACTIONS: Record<DropView, ThreadAction[]> = {
  inbox: ["moveToInbox", "untrash", "notSpam"],
  archive: ["archive"],
  trash: ["trash"],
  junk: ["spam"],
};

/**
 * The action that moves a conversation listed in `view` into a role folder, or null: only the actions the bulk bar offers
 * in that view (so "back to the Prejeto" is Untrash in Koš and "Ni vsiljena pošta" in Neželeno), and none for the
 * folder the conversation is already in.
 */
export function roleDropAction(view: View, target: DropView): ThreadAction | null {
  const offered = actionsFor(view, false, false);
  return ROLE_ACTIONS[target].find((a) => offered.includes(a)) ?? null;
}

/** Whether a list can start a drag at all: some target accepts its conversations. Drafts: none. */
export const canDragFrom = (view: View, folderMoves: boolean) => folderMoves || DROP_VIEWS.some((v) => roleDropAction(view, v) !== null);

/**
 * Whether `target` accepts the drag. A user folder takes conversations of its own mailbox only (a mixed selection fits
 * no user folder; the api moves within one mailbox) and not the folder being shown; a role folder takes any mix of
 * mailboxes (the thread actions work per conversation) unless the conversations are in it.
 */
export function dropState(session: DragSession | null, target: DropTarget): "ok" | "no" {
  if (!session) return "no";
  if (target.kind === "role") return roleDropAction(session.view, target.view) ? "ok" : "no";
  const [only, ...more] = session.mailboxIds;
  return session.folderMoves && only === target.folder.mailboxId && more.length === 0 && session.folderId !== target.folder.id ? "ok" : "no";
}

interface DragState {
  session: DragSession | null;
  start(session: DragSession): void;
  end(): void;
}
export const useDragMove = create<DragState>((set) => ({ session: null, start: (session) => set({ session }), end: () => set({ session: null }) }));

/** How long the pointer rests on the collapsed "Moje mape" heading during a drag before it opens. */
export const SPRING_OPEN_MS = 600;

/** The drag data type: Firefox starts no drag without data; the ids themselves travel in `useDragMove`. */
export const DRAG_TYPE = "application/x-dt-mail-threads";

/** Mouse and trackpad only: on a touch screen the row's swipe and long press keep their meaning (no drag there). */
export function useFinePointer(): boolean {
  const [fine, setFine] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(hover: hover) and (pointer: fine)");
    const update = () => setFine(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return fine;
}

/**
 * Starts a drag of the dragged conversations: the drag data, the small "3 pogovori" preview, and the shared session the
 * sidebar's targets read. The preview is a throw-away element in the page, removed once the browser has taken its picture.
 */
export function beginDrag(e: DragEvent, session: DragSession, label: string) {
  const data = e.dataTransfer;
  data.clearData();
  data.setData(DRAG_TYPE, String(session.ids.length));
  data.effectAllowed = "move";
  const preview = document.createElement("div");
  preview.textContent = label;
  preview.setAttribute("data-drag-preview", "");
  preview.className = "fixed -top-96 left-0 rounded-control border border-line bg-surface px-3 py-1.5 text-sm font-semibold text-ink shadow-lg";
  document.body.appendChild(preview);
  data.setDragImage(preview, -8, -8);
  setTimeout(() => preview.remove(), 0);
  useDragMove.getState().start(session);
}

/**
 * The drop handlers of one sidebar target, and its state: `avail` while any drag is on ("ok" or "no", for dimming the
 * targets that refuse), `over` while the pointer is on it. A refusing target answers dropEffect "none": the browser shows
 * "not allowed" and no drop reaches it (`onDrop` checks again).
 */
export function useDropTarget(target: DropTarget) {
  const session = useDragMove((s) => s.session);
  const [over, setOver] = useState(false);
  // Enters minus leaves: a child of the target fires its own enter and leave, and `relatedTarget` is null in Chromium.
  const depth = useRef(0);
  useEffect(() => {
    if (session) return;
    depth.current = 0;
    setOver(false);
  }, [session]);
  const avail = session ? dropState(session, target) : null;
  const handlers = {
    // Both events are always accepted so the browser keeps this target current (an unaccepted dragenter hands the drag to
    // <body> and the target would never see the pointer leave); a refusing target says dropEffect "none": the cursor shows
    // "not allowed" and the browser sends no drop.
    onDragEnter(e: DragEvent) {
      if (!session) return;
      e.preventDefault();
      depth.current++;
      setOver(true);
    },
    onDragOver(e: DragEvent) {
      if (!session) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = avail === "ok" ? "move" : "none";
    },
    onDragLeave() {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDrop(e: DragEvent) {
      const live = useDragMove.getState().session;
      depth.current = 0;
      setOver(false);
      if (!live || dropState(live, target) !== "ok") return;
      e.preventDefault();
      e.stopPropagation();
      // The source row leaves the list with the move and may never see its dragend: the drag is over here.
      useDragMove.getState().end();
      live.perform(target);
    },
  };
  const attrs = {
    "data-drop-avail": avail ?? undefined,
    "data-drop-over": over && avail ? avail : undefined,
  };
  return { handlers, attrs };
}

/** Tailwind for a target while a drag is on: refusing targets dim, the accepting one under the pointer is outlined. */
export const DROP_CLASS =
  "data-[drop-avail=no]:cursor-not-allowed data-[drop-avail=no]:opacity-50 data-[drop-over=ok]:bg-selected data-[drop-over=ok]:outline-2 data-[drop-over=ok]:-outline-offset-2 data-[drop-over=ok]:outline-ink data-[drop-over=ok]:rounded-control";
