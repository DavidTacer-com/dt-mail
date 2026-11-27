"use client";
import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { applyAction, inverseAction, staysInView, type Page, type ThreadAction, type ThreadSummary, type View } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";

type ThreadPages = InfiniteData<Page<ThreadSummary>, string | null>;

/** Actions offered for a selection in a view (the bulk bar and row buttons). */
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

/**
 * Applies a thread action optimistically to every cached list, then sends it. Threads that leave the view disappear
 * at once; the toast offers undo (the inverse action). On failure every list is restored.
 */
export function useThreadAction(view: View) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();

  const mutation = useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: ThreadAction; undoable: boolean }) => api.threadAction(ids, action),
    onMutate: async ({ ids, action }) => {
      await queryClient.cancelQueries({ queryKey: ["threads"] });
      const snapshot = queryClient.getQueriesData<ThreadPages>({ queryKey: ["threads"] });
      const set = new Set(ids);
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
      return { snapshot };
    },
    onError: (_error, _vars, context) => {
      context?.snapshot.forEach(([key, data]) => queryClient.setQueryData(key, data));
      toast.show({ message: t("toast.failed"), error: true });
    },
    onSuccess: (updated, { ids, action, undoable }) => {
      const byId = new Map(updated.map((th) => [th.id, th]));
      queryClient.setQueriesData<ThreadPages>({ queryKey: ["threads", view] }, (data) =>
        data && { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((th) => byId.get(th.id) ?? th) })) },
      );
      toast.show({
        message: t(`done.${action}`),
        ...(undoable ? { undo: () => run(ids, inverseAction[action], false) } : {}),
      });
    },
    onSettled: (_data, _error, { undoable }) => {
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      // An undo brings threads back into other views: refetch the lists rather than guess their position.
      if (!undoable) void queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
  });

  function run(ids: string[], action: ThreadAction, undoable = true) {
    if (ids.length) mutation.mutate({ ids, action, undoable });
  }
  return run;
}
