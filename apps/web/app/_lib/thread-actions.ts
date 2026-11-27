"use client";
import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ApiError, applyAction, changes, MOVES, staysInView, undoAction, type Page, type ThreadAction, type ThreadSummary, type View, type ViewCount } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";

type ThreadPages = InfiniteData<Page<ThreadSummary>, string | null>;

export interface RunOptions {
  /** Offer undo in the toast (default true). */
  undoable?: boolean;
  /** No toast at all, also not on failure (e.g. marking read on open). */
  silent?: boolean;
}

/** Actions offered for a selection in a view (the bulk bar). */
export function actionsFor(view: View, anyUnread: boolean, allFlagged: boolean): ThreadAction[] {
  const read: ThreadAction = anyUnread ? "markRead" : "markUnread";
  const star: ThreadAction = allFlagged ? "unstar" : "star";
  switch (view) {
    case "archive":
      return ["moveToInbox", "trash", read, star];
    case "trash":
      return ["untrash", read];
    case "junk":
      return ["notSpam", "trash"];
    default:
      return ["archive", "trash", read, star, "spam"];
  }
}

/** The one move a row offers on hover: out of the view, the way users expect there. */
export function quickMove(view: View): ThreadAction {
  return view === "archive" ? "moveToInbox" : view === "trash" ? "untrash" : view === "junk" ? "notSpam" : "archive";
}

/** Change of the view's unread count when `action` hits these threads (optimistic; the server count follows). */
export function unreadDelta(view: View, action: ThreadAction, threads: ThreadSummary[]): number {
  const unread = threads.filter((t) => t.unreadCount > 0).length;
  if (action === "markRead") return -unread;
  if (action === "markUnread") return threads.length - unread;
  return staysInView(view, action) ? 0 : -unread;
}

/**
 * Applies a thread action optimistically to the current view's lists and counts, then sends it. Threads that leave the
 * view disappear at once; the toast offers undo for the threads that changed (back to the view they came from). On
 * failure the lists and counts are refetched (not restored from a snapshot, which could undo a concurrent action).
 */
export function useThreadAction(view: View) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();

  const mutation = useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: ThreadAction } & Required<RunOptions>) => api.threadAction(ids, action),
    onMutate: async ({ ids, action }) => {
      await queryClient.cancelQueries({ queryKey: ["threads", view] });
      const set = new Set(ids);
      const known = new Map<string, ThreadSummary>();
      for (const [, data] of queryClient.getQueriesData<ThreadPages>({ queryKey: ["threads", view] }))
        data?.pages.forEach((p) => p.items.forEach((th) => set.has(th.id) && known.set(th.id, th)));
      const touched = [...known.values()];
      queryClient.setQueriesData<ThreadPages>({ queryKey: ["threads", view] }, (data) =>
        data && {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            items: staysInView(view, action)
              ? p.items.map((th) => (set.has(th.id) ? applyAction(th, action) : th))
              : p.items.filter((th) => !set.has(th.id)),
          })),
        },
      );
      const delta = unreadDelta(view, action, touched);
      if (delta)
        queryClient.setQueryData<ViewCount[]>(["views"], (counts) =>
          counts?.map((c) => (c.view === view ? { ...c, unreadCount: Math.max(0, c.unreadCount + delta) } : c)),
        );
      return { changed: touched.filter((th) => changes(th, action)).map((th) => th.id) };
    },
    onError: (_e, { silent }) => {
      if (!silent) toast.show({ message: t("toast.failed"), error: true });
    },
    onSuccess: (result, { action, undoable, silent }, context) => {
      replace(result.items);
      const changed = context?.changed ?? [];
      if (silent) return;
      // The server's undo token puts back exactly what this action changed (ADR-031). Without one: a move falls back
      // to the inverse move from the client (moves have no token before TASK-013-2); a flag action changed nothing.
      const token = result.undo?.token;
      const undo = !undoable
        ? undefined
        : token
          ? () => void restore(token)
          : MOVES[action] && changed.length
            ? () => run(changed, undoAction(view, action), { undoable: false })
            : undefined;
      toast.show({ message: t(`done.${action}`), ...(undo ? { undo } : {}) });
    },
    onSettled: () => {
      // Other views (and this one, after an undo or a failure) catch up with the server.
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["thread"] });
    },
  });

  /** Rows of the current view's lists replaced by the server's answer. */
  function replace(items: ThreadSummary[]) {
    const byId = new Map(items.map((th) => [th.id, th]));
    queryClient.setQueriesData<ThreadPages>({ queryKey: ["threads", view] }, (data) =>
      data && { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((th) => byId.get(th.id) ?? th) })) },
    );
  }

  /** Undo by token; threads that come back into the view appear with the refetch that follows. */
  async function restore(token: string) {
    try {
      replace(await api.restoreThreads(token));
      toast.show({ message: t("toast.undone") });
    } catch (error) {
      // 404: the token was used (undone elsewhere) or is older than 10 minutes.
      toast.show({ message: t(error instanceof ApiError && error.status === 404 ? "toast.undoExpired" : "toast.failed"), error: true });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["thread"] });
    }
  }

  function run(ids: string[], action: ThreadAction, { undoable = true, silent = false }: RunOptions = {}) {
    if (ids.length) mutation.mutate({ ids, action, undoable, silent });
  }
  return run;
}
