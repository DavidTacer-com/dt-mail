"use client";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { MessageKey } from "@dt-mail/i18n";
import { ApiError, type Folder } from "./api";
import { useApi } from "./api-context";
import { useT } from "./i18n";
import { listHref } from "./search";
import { useToast } from "./toast";

// Folder management in the web (TASK-067, ADR-084): the user's own folders under each mailbox in the sidebar, the
// folder page, "Premakni v" and the create / rename dialog. Every change is the api's (on the IMAP server first); the
// client refetches the folder lists and shows the server's answer.

/** A user folder with its depth in its mailbox's tree (0 = top level), in display order. */
export interface FolderRow {
  folder: Folder;
  depth: number;
}

/**
 * A mailbox's user folders (`manageable`) as a tree in path order: a subfolder right under its parent, one level
 * deeper. A folder whose parent is not a listed user folder (a role folder, a `\Noselect` level) is at the top.
 */
export function folderTree(folders: readonly Folder[]): FolderRow[] {
  const own = folders.filter((f) => f.manageable);
  const byPath = new Map(own.map((f) => [f.path, f]));
  const children = new Map<string | null, Folder[]>();
  for (const f of own) {
    const parent = f.parentPath && byPath.has(f.parentPath) ? f.parentPath : null;
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  const out: FolderRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    const list = (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.path.localeCompare(b.path));
    for (const f of list) {
      out.push({ folder: f, depth });
      walk(f.path, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The folder page: one folder of one mailbox (the mailbox scopes the shell). */
export const folderHref = (f: Pick<Folder, "id" | "mailboxId">) => listHref({ view: "folder", mailboxId: f.mailboxId, folder: f.id, q: null });

/** The message for a failed folder call: the field issue or the conflict the api explains, else a generic one. */
export function folderErrorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "folders.error.failed";
  if (error.status === 503) return "folders.error.unavailable";
  const issue = error.details[0]?.issue;
  const known: Record<string, MessageKey> = {
    blank: "folders.error.blank",
    too_long: "folders.error.too_long",
    delimiter: "folders.error.delimiter",
    invalid_character: "folders.error.invalid_character",
    reserved: "folders.error.reserved",
    folder_exists: "folders.error.folder_exists",
    folder_protected: "folders.error.folder_protected",
    parent_protected: "folders.error.folder_protected",
    folder_gone: "folders.error.folder_gone",
    refused: "folders.error.refused",
  };
  return (issue && known[issue]) || "folders.error.failed";
}

/** Every mailbox's folders (`["folders", id]`, shared with the counts), keyed by mailbox; missing until loaded. */
export function useFolderLists(mailboxIds: readonly string[]): Map<string, Folder[]> {
  const api = useApi();
  const results = useQueries({ queries: mailboxIds.map((id) => ({ queryKey: ["folders", id], queryFn: () => api.folders(id) })) });
  return new Map(mailboxIds.flatMap((id, i) => (results[i]?.data ? [[id, results[i].data] as const] : [])));
}

export type FolderDialogRequest =
  | { kind: "create"; mailboxId?: string | undefined; parentId?: string | undefined; onCreated?: (folder: Folder) => void }
  | { kind: "rename"; folder: Folder };

/** The create / rename dialog, mounted once in the shell (FolderDialog) and opened with `show`. */
export const useFolderDialog = create<{ open: FolderDialogRequest | null; show(r: FolderDialogRequest): void; close(): void }>((set) => ({
  open: null,
  show: (open) => set({ open }),
  close: () => set({ open: null }),
}));

/** "Premakni v" (MoveDialog): conversations of one mailbox; `onMoved` runs once the move is sent. */
export const useMovePicker = create<{ open: { mailboxId: string; threadIds: string[]; onMoved?: () => void } | null; ask(r: { mailboxId: string; threadIds: string[]; onMoved?: () => void }): void; close(): void }>((set) => ({
  open: null,
  ask: (open) => set({ open }),
  close: () => set({ open: null }),
}));

/** Lists, counts and conversations follow a folder change or a move. */
export function refetchFolders(queryClient: ReturnType<typeof useQueryClient>) {
  for (const key of ["folders", "views", "threads", "thread", "rules"]) void queryClient.invalidateQueries({ queryKey: [key] });
}

/**
 * Moves conversations into a user folder (`action: "move"`), with "Razveljavi" by the server's token as every move.
 * Resolves true when the server took it.
 */
export function useMoveToFolder() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useT();
  const toast = useToast();
  return async (threadIds: string[], folder: Pick<Folder, "id" | "name">): Promise<boolean> => {
    try {
      const result = await api.moveThreads(threadIds, folder.id);
      const token = result.undo?.token;
      const undo = async () => {
        try {
          await api.restoreThreads(token!);
          toast.show({ message: t("toast.undone") });
        } catch (error) {
          toast.show({ message: t(error instanceof ApiError && error.status === 404 ? "toast.undoExpired" : "toast.failed"), error: true });
        } finally {
          refetchFolders(queryClient);
        }
      };
      toast.show({ message: t("move.done", { name: folder.name }), ...(token ? { undo: () => void undo() } : {}) });
      return true;
    } catch {
      toast.show({ message: t("toast.failed"), error: true });
      return false;
    } finally {
      refetchFolders(queryClient);
    }
  };
}

/**
 * Deletes a user folder after the user confirmed. A folder with mail or subfolders is refused by the api (nothing
 * changes): the toast says so and offers to open the folder. Resolves true when it was deleted.
 */
export function useDeleteFolder(open: (folder: Folder) => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t, tn } = useT();
  const toast = useToast();
  return async (folder: Folder): Promise<boolean> => {
    try {
      const { disabledRules } = await api.deleteFolder(folder.id);
      toast.show({ message: disabledRules > 0 ? tn("folders.deletedRules", disabledRules, { name: folder.name }) : t("folders.deleted", { name: folder.name }) });
      return true;
    } catch (error) {
      const issue = error instanceof ApiError ? error.details[0]?.issue : undefined;
      if (issue === "folder_not_empty") toast.show({ message: t("folders.notEmpty", { name: folder.name }), error: true, sticky: true, action: { label: t("folders.open"), run: () => open(folder) } });
      else if (issue === "folder_has_subfolders") toast.show({ message: t("folders.hasSubfolders", { name: folder.name }), error: true });
      else toast.show({ message: t(folderErrorKey(error), { d: folder.delimiter ?? "/" }), error: true });
      return false;
    } finally {
      refetchFolders(queryClient);
    }
  };
}
