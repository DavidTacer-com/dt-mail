"use client";
import { useEffect, useId, useRef } from "react";
import { folderTree, useFolderDialog, useFolderLists, useMovePicker, useMoveToFolder } from "../_lib/folders";
import type { Folder } from "../_lib/api";
import { useT } from "../_lib/i18n";
import { useMailboxes } from "../_lib/use-mailboxes";
import { Icon } from "./Icon";

/**
 * "Premakni v" (TASK-067): the user folders of the conversations' mailbox, as a tree, and "Ustvari novo mapo", which opens
 * the folder dialog and moves into the new folder once it exists. Mounted once in the shell, opened with
 * `useMovePicker().ask`. A native modal `<dialog>`; focus returns to the opener.
 */
const row = "flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink md:min-h-10";

export function MoveDialog() {
  const { t } = useT();
  const { open, close } = useMovePicker();
  const showFolder = useFolderDialog((s) => s.show);
  const move = useMoveToFolder();
  const { byId } = useMailboxes();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const opener = useRef<Element | null>(null);
  const lists = useFolderLists(open ? [open.mailboxId] : []);
  const folders = open ? lists.get(open.mailboxId) : undefined;
  const tree = folderTree(folders ?? []);
  const release = () => {
    opener.current?.removeAttribute("data-confirm-opener");
    opener.current = null;
  };

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      release();
      opener.current = document.activeElement;
      opener.current?.setAttribute("data-confirm-opener", "");
      d.showModal();
      requestAnimationFrame(() => d.querySelector<HTMLElement>("[data-move-target], [data-move-create]")?.focus());
    }
    if (!open && d.open) d.close();
  }, [open]);

  const pick = (folder: Folder) => {
    if (!open) return;
    const { threadIds, onMoved } = open;
    ref.current?.close();
    close();
    onMoved?.();
    void move(threadIds, folder);
  };
  const create = () => {
    if (!open) return;
    const { threadIds, onMoved, mailboxId } = open;
    ref.current?.close();
    close();
    showFolder({
      kind: "create",
      mailboxId,
      onCreated: (folder) => {
        onMoved?.();
        void move(threadIds, folder);
      },
    });
  };

  return (
    <dialog
      ref={ref}
      data-testid="move-dialog"
      aria-labelledby={open ? titleId : undefined}
      onClose={() => {
        if (ref.current?.open) return;
        release();
        if (useMovePicker.getState().open) close();
      }}
      className="m-auto w-[min(400px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      {open && (
        <div className="flex max-h-[min(560px,80dvh)] flex-col">
          <div className="flex items-start justify-between gap-2 px-5 pt-5 pb-2">
            <div className="min-w-0">
              <h2 id={titleId} className="font-read text-xl font-semibold">
                {t("move.title")}
              </h2>
              {byId.size > 1 && <p className="truncate text-sm text-muted">{byId.get(open.mailboxId)?.address}</p>}
            </div>
            <button type="button" aria-label={t("folders.dialog.cancel")} onClick={() => ref.current?.close()} className="-mt-1 -mr-2 grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink">
              <Icon name="close" size={18} />
            </button>
          </div>
          <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2">
            {folders && tree.length === 0 && <li className="px-3 py-2 text-muted">{t("move.none")}</li>}
            {tree.map((r) => (
              <li key={r.folder.id}>
                <button type="button" data-move-target onClick={() => pick(r.folder)} className={row} style={{ paddingLeft: `${12 + r.depth * 18}px` }}>
                  <Icon name="folder" size={18} />
                  <span className="min-w-0 flex-1 truncate">{r.folder.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-line p-2">
            <button type="button" data-move-create onClick={create} className={`${row} font-semibold`}>
              <Icon name="plus" size={18} />
              {t("move.create")}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
