// The thread list's few keys (TASK-021b; rules in docs/tasks/TASK-021b-list-keys.md): ↑/↓ and Home/End move through
// the list (and the expanded conversations' messages, TASK-051), →/← expand and collapse a conversation, Backspace/Delete move the thread to Trash, "s" stars or unstars it (TASK-034c), "!" reports it as spam or, in Junk, as not spam (TASK-070), Escape closes the conversation in a single pane. Pure, so the
// guards are unit tested: a key typed into a field, the composer, a dialog or an IME composition never reaches the list.

/** What a key does in the list, or null when it must be left alone. */
export type ListKey = "up" | "down" | "first" | "last" | "trash" | "close" | "extendUp" | "extendDown" | "toggle" | "star" | "expand" | "collapse" | "spam";

/** The parts of a `KeyboardEvent` the decision reads. */
export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode: number;
  repeat: boolean;
  defaultPrevented: boolean;
}

/** Where focus is: the page itself (`<body>`), the list or reading pane, or somewhere the keys mean something else. */
export type Where = "page" | "scope" | "typing" | "elsewhere";

/** Text entry and widgets that use arrows or Backspace themselves (checkboxes are not text: Backspace on one acts). */
export const TYPING =
  "input:not([type=checkbox]), textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox], [role=searchbox], [role=listbox], [role=menu], [role=menubar], [role=radiogroup], [role=slider], [role=spinbutton]";
/** Dialogs (the confirm and mailbox dialogs, the drawer, a docked composer) and every composer. */
export const SHIELDED = "dialog, [role=dialog], [role=alertdialog], [data-composer]";
/** The list pane and the reading pane (`data-list-keys` on both sections). */
export const SCOPE = "[data-list-keys]";

interface Target {
  tagName: string;
  closest: (selector: string) => unknown;
}

/** Classifies the focused element (`document.activeElement`, or the event target). */
export function whereIs(el: Target | null): Where {
  if (!el || el.tagName === "BODY" || el.tagName === "HTML") return "page";
  if (el.closest(TYPING) || el.closest(SHIELDED)) return "typing";
  return el.closest(SCOPE) ? "scope" : "elsewhere";
}

const KEYS: Readonly<Record<string, ListKey>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowRight: "expand",
  ArrowLeft: "collapse",
  Home: "first",
  End: "last",
  Backspace: "trash",
  Delete: "trash",
  Escape: "close",
  " ": "toggle",
  s: "star",
  S: "star", // Caps Lock
};

/**
 * The list key for a key press, or null:
 * - only in the list, the reading pane or on `<body>`, never while typing or in a dialog or composer (`where`);
 * - never while a modal is open (`modal`: an open `<dialog>`, the drawer, a full-screen composer);
 * - no modifier at all (Ctrl, ⌘, Alt, Shift), no IME composition (`isComposing`, key code 229); the one exception is
 *   Shift with ↑/↓ alone, which extends the selection (TASK-015c);
 * - not when something else already handled it (`defaultPrevented`);
 * - Backspace, Delete and Space never repeat: holding the key moves or toggles one thread, not the whole list.
 */
export function listKey(e: KeyInput, where: Where, modal: boolean): ListKey | null {
  if (where === "typing" || where === "elsewhere" || modal) return null;
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  // "!" is Gmail's Report spam (TASK-070). It is typed with Shift on most layouts, so it is decided before the Shift rule.
  if (e.key === "!") return e.repeat ? null : "spam";
  if (e.shiftKey) return e.key === "ArrowUp" ? "extendUp" : e.key === "ArrowDown" ? "extendDown" : null;
  const key = KEYS[e.key] ?? null;
  if ((key === "trash" || key === "toggle" || key === "star") && e.repeat) return null;
  return key;
}

/**
 * The row an arrow, Home or End moves to, from `from` (the focused row, else the open one; -1 for none) in a list of
 * `count` rows: ↓ from none is the first row, ↑ from none the first too; the ends hold (no wrap). Null: no rows.
 */
export function moveTo(key: "up" | "down" | "first" | "last", from: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === "first") return 0;
  if (key === "last") return count - 1;
  if (from < 0 || from >= count) return 0;
  return key === "down" ? Math.min(from + 1, count - 1) : Math.max(from - 1, 0);
}

/** Rows from the end of the loaded list at which the next page is asked for (before the sentinel would). */
export const PREFETCH_ROWS = 5;

/** Whether moving to row `at` of `count` loaded rows should load the next page. */
export const nearEnd = (at: number, count: number) => at >= count - PREFETCH_ROWS;
