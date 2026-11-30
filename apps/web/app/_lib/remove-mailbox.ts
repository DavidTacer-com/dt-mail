"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, type Mailbox } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { useToast } from "./toast";

/** Only further mailboxes can be removed: the primary one is the account's address (TASK-023-2, TASK-036). */
export const canRemove = (m: Pick<Mailbox, "isPrimary">): boolean => !m.isPrimary;

/** Only a further mailbox on a known server can become the primary address (sign-in never uses manual servers, TASK-036). */
export const canMakePrimary = (m: Pick<Mailbox, "isPrimary" | "manual">): boolean => !m.isPrimary && !m.manual;

/** The mailbox list without the removed one (optimistic; a copy, never changed in place). */
export function withoutMailbox<T extends Pick<Mailbox, "id">>(list: T[] | undefined, id: string): T[] | undefined {
  return list?.filter((m) => m.id !== id);
}

/**
 * What a `DELETE /mailboxes/:id` answer means for the user: 204 and 404 (already removed, e.g. in another tab) both
 * leave the mailbox gone; 409 `primary_mailbox` (a stale list) and anything else are failures.
 */
export function removeOutcome(error: unknown): "removed" | "primary" | "failed" {
  if (error === null || error === undefined) return "removed";
  if (!(error instanceof ApiError)) return "failed";
  if (error.status === 404) return "removed";
  if (error.status === 409 && error.details.some((d) => d.field === "id" && d.issue === "primary_mailbox")) return "primary";
  return "failed";
}

/**
 * Removes a further mailbox after the user confirmed: it leaves the switcher at once (a scope on it falls back to All
 * inboxes, `MailShell`), the toast names it; a failure shows the error and the refetch brings it back. Everything that
 * lists or counts mailboxes is refetched either way.
 */
export function useRemoveMailbox() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: async (m: Pick<Mailbox, "id" | "address">) => {
      try {
        await api.removeMailbox(m.id);
      } catch (error) {
        if (removeOutcome(error) !== "removed") throw error;
      }
    },
    onMutate: async (m) => {
      await queryClient.cancelQueries({ queryKey: ["mailboxes"] });
      queryClient.setQueryData<Mailbox[]>(["mailboxes"], (list) => withoutMailbox(list, m.id));
      queryClient.removeQueries({ queryKey: ["folders", m.id] });
    },
    onSuccess: (_r, m) => toast.show({ message: t("mailbox.remove.done", { address: m.address }) }),
    onError: (error) => toast.show({ message: t(removeOutcome(error) === "primary" ? "mailbox.remove.primary" : "toast.failed"), error: true }),
    onSettled: () => {
      for (const key of ["mailboxes", "folders", "views", "threads", "thread", "identities", "me"]) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  return (m: Pick<Mailbox, "id" | "address">) => mutation.mutate(m);
}
