import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";
import { actionErrorKey } from "./thread-actions";
import type { ThreadDetail, ThreadSummary } from "./api";

// A star on one message of a conversation (TASK-082). In a conversation that several people answer, the user marks the
// replies that still need something, not the whole conversation. The api already takes star / unstar on single
// messages (`POST /messages/actions`, IMAP `\Flagged` by the worker); the conversation is starred while any of its
// messages is, so it stays in "Z zvezdico" until the last starred message is unstarred.

type ThreadPages = { pages: { items: ThreadSummary[] }[] };

/** The detail with these messages starred or not (pure, unit tested). */
export function withMessageStar(detail: ThreadDetail, messageIds: readonly string[], star: boolean): ThreadDetail {
  const ids = new Set(messageIds);
  return { ...detail, messages: detail.messages.map((m) => (ids.has(m.id) ? { ...m, flagged: star } : m)) };
}

/** A conversation is starred while any of its messages is. */
export const threadStarred = (detail: ThreadDetail) => detail.messages.some((m) => m.flagged);

/**
 * Stars or unstars one message: the sub-row and the conversation's own star change at once (detail and list caches),
 * then the lists and counts are refetched (a conversation whose last star goes leaves "Z zvezdico"). No undo toast: the
 * same click puts it back, as the conversation row's star mark.
 */
export function useMessageStar(threadId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ messageId, star }: { messageId: string; star: boolean }) => api.starMessages([messageId], star),
    onMutate: async ({ messageId, star }) => {
      await queryClient.cancelQueries({ queryKey: ["thread", threadId] });
      const before = queryClient.getQueryData<ThreadDetail>(["thread", threadId]);
      if (!before) return;
      const after = withMessageStar(before, [messageId], star);
      queryClient.setQueryData(["thread", threadId], after);
      const flagged = threadStarred(after);
      queryClient.setQueriesData<ThreadPages>({ queryKey: ["threads"] }, (data) =>
        data?.pages
          ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((th) => (th.id === threadId ? { ...th, flagged } : th)) })) }
          : data,
      );
    },
    onError: (error) => toast.show({ message: t(actionErrorKey(error)), error: true }),
    onSettled: () => {
      for (const key of ["views", "threads", "thread"]) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
}
