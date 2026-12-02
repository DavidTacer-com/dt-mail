import type { ThreadAction, ViewAction } from "./api";

// "Select all" in the thread list (TASK-045, Gmail's rules): the header checkbox selects the loaded rows; when all of
// them are and the view has more, a banner offers every conversation of the view, for which only read and unread are
// offered (ADR-069: the api takes a view scope for those two only).

/** The header checkbox: ticked when every loaded row is selected (or the whole view), mixed when some are. */
export function headerCheck(loaded: readonly string[], selected: ReadonlySet<string>, allInView: boolean): { checked: boolean; indeterminate: boolean } {
  if (allInView) return { checked: true, indeterminate: false };
  const n = loaded.filter((id) => selected.has(id)).length;
  return { checked: n > 0 && n === loaded.length, indeterminate: n > 0 && n < loaded.length };
}

/** What the banner under the header says: nothing, the page is selected (offer the view), or the whole view is. */
export function bannerState(o: { loaded: number; selected: number; hasMore: boolean; allInView: boolean; searching: boolean }): "none" | "page" | "view" {
  if (o.searching) return "none";
  if (o.allInView) return "view";
  return o.hasMore && o.loaded > 0 && o.selected === o.loaded ? "page" : "none";
}

/** The actions a selection of the whole view offers (v1); every other one is shown disabled with the reason. */
export const VIEW_ACTIONS: readonly ViewAction[] = ["markRead", "markUnread"];
export const worksOnView = (action: ThreadAction): action is ViewAction => (VIEW_ACTIONS as readonly string[]).includes(action);

/** "Mark all as read" asks first above one page of conversations (the confirm shows the count). */
export const CONFIRM_ABOVE = 50;
export const needsConfirm = (threads: number) => threads > CONFIRM_ABOVE;
