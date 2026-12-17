"use client";
import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { ApiError, applyAction, countView, staysInView, type Nudge, type Page, type TrashScope, type ThreadAction, type ThreadSummary, type View, type ViewAction, type ViewCount } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import type { MessageKey } from "@dt-mail/i18n";
import { useToast } from "./toast";
import { useKept } from "./unread-view";
import { NUDGES_PREFIX, nudgesAfter } from "./nudges";
import { blockCandidate, blockingEntry } from "./rules";
import type { BlockedSender } from "./api/types";

export type ThreadPages = InfiniteData<Page<ThreadSummary>, string | null>;

export interface RunOptions {
  /** Offer undo in the toast (default true). */
  undoable?: boolean;
  /** No toast at all, also not on failure (e.g. marking read on open). */
  silent?: boolean;
  /** `markRead` only (TASK-058): only these messages of the threads (the ones the reader saw), not mail that came later. */
  messageIds?: string[];
}

/** Actions offered for a selection in a view (the bulk bar). */
export function actionsFor(view: View, anyUnread: boolean, allFlagged: boolean): ThreadAction[] {
  const read: ThreadAction = anyUnread ? "markRead" : "markUnread";
  const star: ThreadAction = allFlagged ? "unstar" : "star";
  switch (view) {
    case "archive":
      return ["moveToInbox", "trash", read, star];
    case "folder":
      // A user folder (TASK-067): back to the Inbox, Trash, read, star, Spam (as an ordinary folder in the api).
      return ["moveToInbox", "trash", read, star, "spam"];
    case "trash":
      return ["untrash", "deleteForever", read];
    case "junk":
      return ["notSpam", "trash"];
    case "drafts":
      // TASK-018h: in Drafts deleting discards the drafts only; moving a conversation out of Drafts means nothing.
      return ["discardDrafts", read, star];
    default:
      return ["archive", "trash", read, star, "spam"];
  }
}

/**
 * Report spam for an open conversation (TASK-070): "spam" where the bulk bar offers it, "notSpam" in Junk, nothing
 * elsewhere (Archive, Trash, Drafts). Shared by the reader toolbar and the `!` key, so both follow the bulk bar.
 */
export function spamAction(view: View): ThreadAction | null {
  const offered = actionsFor(view, false, false);
  return offered.includes("spam") ? "spam" : offered.includes("notSpam") ? "notSpam" : null;
}

/** The key hint of Report spam in its tooltips, and for assistive technology (TASK-070). */
export const SPAM_KEY = ["!"];
export const SPAM_ARIA = "!";

/** The one move a row offers on hover: out of the view, the way users expect there. */
export function quickMove(view: View): ThreadAction {
  return view === "archive" || view === "folder" ? "moveToInbox" : view === "trash" ? "untrash" : view === "junk" ? "notSpam" : "archive";
}

/**
 * A row's hover actions (TASK-034), in this order: the view's move, Delete (to Trash; in Trash itself Delete forever,
 * TASK-023-1, after a confirm), mark read or unread, and last the star (TASK-034c; not in Trash and Junk, where the
 * bulk bar has none either).
 */
export function quickActions(view: View, unread: boolean, flagged = false): ThreadAction[] {
  const read: ThreadAction = unread ? "markRead" : "markUnread";
  const base: ThreadAction[] = view === "drafts" ? [deleteAction(view), read] : [quickMove(view), deleteAction(view), read];
  return canStar(view) ? [...base, flagged ? "unstar" : "star"] : base;
}

/**
 * What Delete (the button, Backspace and Delete) does in a view: to Trash; in Trash delete forever (TASK-023-1); in
 * Drafts discard the drafts and nothing else (TASK-018h: moving the conversation there took its received mail along).
 */
export const deleteAction = (view: View): ThreadAction => (view === "trash" ? "deleteForever" : view === "drafts" ? "discardDrafts" : "trash");

/** Starring is offered where the bulk bar offers it: not in Trash and Junk. */
export const canStar = (view: View) => view !== "trash" && view !== "junk";

/**
 * The Trash lists after emptying Trash (optimistic, TASK-023-1): the rows of the emptied mailboxes go (one mailbox's,
 * or a domain group's, TASK-035-2), or every row with no older page left (All inboxes: `mailboxIds` undefined). The
 * refetch that follows brings what reached Trash after the request.
 */
export function emptiedTrash(data: ThreadPages, mailboxIds: readonly string[] | undefined): ThreadPages {
  const gone = mailboxIds && new Set(mailboxIds);
  return {
    ...data,
    pages: data.pages.map((p) =>
      gone ? { ...p, items: p.items.filter((th) => !gone.has(th.mailboxId)) } : { items: [], nextCursor: null },
    ),
  };
}

const ISSUE_KEYS: Readonly<Record<string, MessageKey>> = {
  trash_folder_not_created: "toast.error.trashNotCreated",
  archive_folder_not_created: "toast.error.archiveNotCreated",
  junk_folder_not_created: "toast.error.junkNotCreated",
  no_trash_folder: "toast.error.noTrash",
  no_archive_folder: "toast.error.noArchive",
  no_junk_folder: "toast.error.noJunk",
  no_inbox_folder: "toast.error.noInbox",
  sending: "toast.error.draftSending",
};

/**
 * The toast text for a failed thread action: a specific message for every error the api explains (a role folder the
 * server refused to create or that cannot exist, ADR-044; a thread gone meanwhile), the generic one only for the rest
 * (network, server errors, anything unknown).
 */
export function actionErrorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "toast.failed";
  if (error.status === 409) {
    for (const d of error.details) {
      const key = d.field === "action" || (d.field === "threadIds" && d.issue === "sending") ? ISSUE_KEYS[d.issue] : undefined;
      if (key) return key;
    }
  }
  if (error.status === 404 && error.code === "not_found") return "toast.error.gone";
  return "toast.failed";
}

/** Change of the view's unread count when `action` hits these threads (optimistic; the server count follows). */
export function unreadDelta(view: View, action: ThreadAction, threads: ThreadSummary[]): number {
  const unread = threads.filter((t) => t.unreadCount > 0).length;
  if (action === "markRead") return -unread;
  if (action === "markUnread") return threads.length - unread;
  return staysInView(view, action) ? 0 : -unread;
}

/** Counts, lists and open conversations refetched after a change to mail. */
function refetchMail(queryClient: QueryClient) {
  for (const key of ["views", "folders", "threads", "thread"]) void queryClient.invalidateQueries({ queryKey: [key] });
}

/**
 * Applies a thread action optimistically to the current view's lists and counts, then sends it. Threads that leave the
 * view disappear at once; the toast offers undo by the server's token (exactly what the action changed). On
 * failure the lists and counts are refetched (not restored from a snapshot, which could undo a concurrent action).
 */
/**
 * The list an action updates optimistically. Default: the view's lists (`["threads", view]`) and its count. Search
 * results (TASK-020) pass their own key, keep threads unless they go to Trash or Spam, and leave counts to the refetch.
 */
export interface ActionList {
  key: readonly unknown[];
  stays: (action: ThreadAction) => boolean;
  counts: boolean;
}

export function useThreadAction(view: View, list?: ActionList) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();
  // Read at call time (not a render subscription): the action runs long after this render.
  const kept = () => useKept.getState();
  const key = list?.key ?? ["threads", view];
  const stays = list?.stays ?? ((action: ThreadAction) => staysInView(view, action));
  const counts = list?.counts ?? true;

  const mutation = useMutation({
    // The view goes along (TASK-018h): the api refuses a move taken in Drafts. Search results have no view of their own.
    mutationFn: ({ ids, action, messageIds }: { ids: string[]; action: ThreadAction } & Required<Omit<RunOptions, "messageIds">> & Pick<RunOptions, "messageIds">) =>
      api.threadAction(ids, action, list ? undefined : countView(view), messageIds),
    onMutate: async ({ ids, action }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const set = new Set(ids);
      // Reply reminders (TASK-064) on top of the Inbox follow the action at once; archive, delete, spam and move close them.
      await queryClient.cancelQueries({ queryKey: NUDGES_PREFIX });
      queryClient.setQueriesData<Nudge[]>({ queryKey: NUDGES_PREFIX }, (list) => list && nudgesAfter(list, set, action));
      const known = new Map<string, ThreadSummary>();
      for (const [, data] of queryClient.getQueriesData<ThreadPages>({ queryKey: key }))
        data?.pages.forEach((p) => p.items.forEach((th) => set.has(th.id) && known.set(th.id, th)));
      const touched = [...known.values()];
      if (view === "unread" && !list) {
        // Read here: kept in the list until the user leaves the view (ADR-041). Moved out of the Inbox: gone.
        if (!staysInView(view, action)) kept().drop(ids);
        else {
          kept().update([...kept().rows.values()].filter((th) => set.has(th.id)).map((th) => applyAction(th, action)));
          if (action === "markRead") kept().keep(touched.map((th) => applyAction(th, action)));
          // Unread again: the server lists it, so it is no longer a kept row (the list shows its optimistic row meanwhile).
          if (action === "markUnread") kept().drop(ids);
        }
      }
      queryClient.setQueriesData<ThreadPages>({ queryKey: key }, (data) =>
        data && {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            items: stays(action)
              ? p.items.map((th) => (set.has(th.id) ? applyAction(th, action) : th))
              : p.items.filter((th) => !set.has(th.id)),
          })),
        },
      );
      const delta = counts ? unreadDelta(view, action, touched) : 0;
      if (delta)
        queryClient.setQueryData<ViewCount[]>(["views"], (counts) =>
          counts?.map((c) => (c.view === countView(view) ? { ...c, unreadCount: Math.max(0, c.unreadCount + delta) } : c)),
        );
      return { touched };
    },
    onError: (error, { silent }) => {
      if (!silent) toast.show({ message: t(actionErrorKey(error)), error: true });
    },
    onSuccess: (result, { action, undoable, silent }, context) => {
      replace(result.items);
      if (silent) return;
      // Undo only by the server's token, which puts back exactly what this action changed (ADR-031). No token: the
      // server changed nothing (e.g. already archived elsewhere), so an inverse action could only undo someone else's.
      const token = result.undo?.token;
      const undo = undoable && token ? { undo: () => void restore(token) } : {};
      // TASK-060 (ADR-079, the Owner's request): after Spam, block the sender in one tap (one sender only); after "Ni
      // vsiljena pošta" on a blocked sender's mail, unblock.
      const sender = action === "spam" || action === "notSpam" ? blockCandidate(context?.touched ?? []) : null;
      const id = toast.show({ message: t(`done.${action}`), ...undo, ...(action === "spam" && sender ? { action: { label: t("blocked.block"), run: () => void block(sender) } } : {}) });
      if (action === "notSpam" && sender)
        void queryClient
          .fetchQuery({ queryKey: ["blocked-senders"], queryFn: () => api.blockedSenders(), staleTime: 30_000 })
          .then((list) => {
            const entry = blockingEntry(list, sender);
            if (entry && useToast.getState().toast?.id === id) toast.show({ message: t(`done.${action}`), ...undo, action: { label: t("blocked.unblock"), run: () => void unblock(entry) } });
          })
          .catch(() => undefined);
    },
    // Other views (and this one, after an undo or a failure) catch up with the server.
    onSettled: () => refetchMail(queryClient),
  });

  /** Rows of the current view's lists replaced by the server's answer. */
  function replace(items: ThreadSummary[]) {
    if (view === "unread" && !list) kept().update(items);
    const byId = new Map(items.map((th) => [th.id, th]));
    queryClient.setQueriesData<ThreadPages>({ queryKey: key }, (data) =>
      data && { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((th) => byId.get(th.id) ?? th) })) },
    );
  }

  async function block(address: string) {
    try {
      await api.blockSender(address);
      toast.show({ message: t("blocked.done", { address }) });
    } catch (error) {
      const issue = error instanceof ApiError ? error.details[0]?.issue : undefined;
      toast.show({ message: t(issue === "own_address" || issue === "own_domain" ? "blocked.own" : "toast.failed"), error: true });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["blocked-senders"] });
    }
  }

  async function unblock(entry: BlockedSender) {
    try {
      await api.unblockSender(entry.id);
      toast.show({ message: t("blocked.undone", { address: entry.value }) });
    } catch {
      toast.show({ message: t("toast.failed"), error: true });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["blocked-senders"] });
    }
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
      refetchMail(queryClient);
    }
  }

  function run(ids: string[], action: ThreadAction, { undoable = true, silent = false, messageIds }: RunOptions = {}) {
    if (ids.length) mutation.mutate({ ids, action, undoable, silent, ...(messageIds ? { messageIds } : {}) });
  }
  return run;
}

/**
 * Empties Trash (TASK-023-1) after the user confirmed: one mailbox's (`mailboxId`, mailbox scope), a domain group's
 * (`domain` with its mailboxes' ids, TASK-035-2) or every Trash (All inboxes). The rows go at once; the toast has no undo
 * (none exists); a failure shows the error toast and the refetch brings the rows back.
 */
export function useEmptyTrash() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: ({ scope }: { scope: TrashScope; mailboxIds: string[] | undefined }) => api.emptyTrash(scope),
    onMutate: async ({ mailboxIds }) => {
      await queryClient.cancelQueries({ queryKey: ["threads", "trash"] });
      queryClient.setQueriesData<ThreadPages>({ queryKey: ["threads", "trash"] }, (data) => data && emptiedTrash(data, mailboxIds));
    },
    onError: () => toast.show({ message: t("toast.failed"), error: true }),
    onSuccess: () => toast.show({ message: t("trash.empty.done") }),
    onSettled: () => refetchMail(queryClient),
  });
  /** `mailboxIds`: the mailboxes whose rows go at once (undefined: all). */
  return (scope: TrashScope, mailboxIds: string[] | undefined) => mutation.mutate({ scope, mailboxIds });
}

/** The loaded rows after read/unread on the whole view (optimistic, TASK-045): every row gets the action's read state. */
export function markedAll(data: ThreadPages, action: ViewAction): ThreadPages {
  return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((th) => applyAction(th, action)) })) };
}

/**
 * Read or unread on every thread of a view (TASK-045, ADR-069), after the user confirmed or chose "all in view": the
 * scope's list filters go to `POST /threads/actions/all` with the count's `asOf` as cutoff. Loaded rows change at once
 * (in Unread they are kept, read, until the view is left, as any row read there); the toast says how many changed and
 * that there is no undo; counts and lists are refetched.
 */
export function useViewAction(view: View, scope: { mailboxId: string | undefined; domain: string | undefined; folderId?: string | undefined }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t, tn, locale } = useT();
  const toast = useToast();
  const key = ["threads", view, view === "folder" && scope.folderId ? `folder:${scope.folderId}` : (scope.mailboxId ?? (scope.domain ? `@${scope.domain}` : "all"))];
  const mutation = useMutation({
    mutationFn: ({ action, before }: { action: ViewAction; before: string | undefined }) => api.viewAction(action, { view, mailboxId: scope.mailboxId, domain: scope.domain, folderId: scope.folderId }, before),
    onMutate: async ({ action }) => {
      await queryClient.cancelQueries({ queryKey: key });
      if (view === "unread" && action === "markRead") {
        const loaded = queryClient.getQueryData<ThreadPages>(key)?.pages.flatMap((p) => p.items) ?? [];
        useKept.getState().keep(loaded.map((th) => applyAction(th, action)));
      }
      queryClient.setQueryData<ThreadPages>(key, (data) => data && markedAll(data, action));
    },
    onError: (error) => toast.show({ message: t(actionErrorKey(error)), error: true }),
    onSuccess: ({ threads }, { action }) =>
      toast.show({ message: threads ? tn(action === "markRead" ? "done.markAll.read" : "done.markAll.unread", threads, { n: threads.toLocaleString(locale) }) : t("done.markAll.none") }),
    onSettled: () => refetchMail(queryClient),
  });
  return (action: ViewAction, before: string | undefined) => mutation.mutate({ action, before });
}
