import type { ThreadAction, View } from "./api";
import { deleteAction, quickMove } from "./thread-actions";

/**
 * Swipe a row left on a phone (TASK-062): the row follows the finger and snaps open on two buttons, Archive and Delete.
 * No swipe right (it only closes an open row). The rules live here as pure functions; `ThreadList` owns the pointers.
 */

/** Width of one revealed button, px. */
export const SWIPE_BUTTON = 76;
/** Movement before the gesture picks a direction, px. */
export const SWIPE_LOCK = 10;
/** A flick faster than this (px/ms) opens or closes whatever the distance. */
export const SWIPE_FLICK = 0.5;
/** A touch this close to the screen's edges belongs to the system / the drawer, never to a row, px. */
export const SWIPE_EDGE = 24;

/**
 * The buttons a swipe reveals, in screen order (left to right): Archive where the view offers it (its quick move is
 * Archive: Inbox, Starred, Sent, Drafts excluded), then the view's own Delete (to Trash; Delete forever in Trash;
 * Discard draft in Drafts). Archive, Trash and Junk have no Archive, Drafts has only the discard.
 */
export function swipeActions(view: View): ThreadAction[] {
  const move = quickMove(view);
  return move === "archive" && view !== "drafts" ? [move, deleteAction(view)] : [deleteAction(view)];
}

export const swipeWidth = (n: number) => n * SWIPE_BUTTON;

/** Which way a touch is going once it moved `SWIPE_LOCK` px: along the row ("h") or up and down ("v"); undecided before. */
export function lockDirection(dx: number, dy: number): "h" | "v" | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_LOCK) return null;
  return Math.abs(dx) > Math.abs(dy) ? "h" : "v";
}

/** The row's offset (≤ 0, ≥ −width) after the finger moved `dx` from where the row was (`base`: 0 closed, −width open). */
export const swipeOffset = (base: number, dx: number, width: number) => Math.min(0, Math.max(-width, base + dx));

/** Where a released row settles: by distance (past half) or by a flick (`velocity` px/ms, negative = left). */
export function settle(offset: number, velocity: number, width: number): "open" | "closed" {
  if (velocity <= -SWIPE_FLICK) return "open";
  if (velocity >= SWIPE_FLICK) return "closed";
  return offset <= -width / 2 ? "open" : "closed";
}

/** A touch may start a swipe away from the screen's side edges (the drawer's and the system's back gesture). */
export const startsAwayFromEdge = (x: number, screenWidth: number) => x > SWIPE_EDGE && x < screenWidth - SWIPE_EDGE;
