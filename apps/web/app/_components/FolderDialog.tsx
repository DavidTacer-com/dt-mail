"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { folderNameIssue } from "@dt-mail/core";
import type { Folder } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { folderErrorKey, folderTree, refetchFolders, useFolderDialog, useFolderLists } from "../_lib/folders";
import { useT } from "../_lib/i18n";
import { useMailboxes } from "../_lib/use-mailboxes";
import { useToast } from "../_lib/toast";

/**
 * Create or rename a user folder (TASK-067), mounted once in the shell and opened with `useFolderDialog().show`. A
 * native modal `<dialog>` like the snooze picker: the page behind is inert, Escape closes it, focus returns to the
 * control that opened it. Create asks for the mailbox (when the user has several and none was given) and the parent
 * (top level or one of the mailbox's folders); the name is checked as the api checks it before anything is sent, and
 * the server's answer (a name taken, a refusal) is shown in the dialog. The folder exists on the server when it closes.
 */
const button = "min-h-11 rounded-control px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
const field = "min-h-11 rounded-control border border-line bg-surface px-3 text-ink";

export function FolderDialog() {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { open, close } = useFolderDialog();
  const { list: mailboxes } = useMailboxes();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const errorId = useId();
  const [name, setName] = useState("");
  const [mailboxId, setMailboxId] = useState("");
  const [parentId, setParentId] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opener = useRef<Element | null>(null);
  const lists = useFolderLists(mailboxId ? [mailboxId] : []);
  const tree = folderTree(lists.get(mailboxId) ?? []);
  const delimiter = (lists.get(mailboxId) ?? []).find((f) => f.specialUse === "inbox")?.delimiter ?? "/";

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      opener.current?.setAttribute("data-confirm-opener", "");
      setProblem(null);
      setBusy(false);
      if (open.kind === "rename") {
        setName(open.folder.name);
        setMailboxId(open.folder.mailboxId);
        setParentId("");
      } else {
        setName("");
        setMailboxId(open.mailboxId ?? mailboxes[0]?.id ?? "");
        setParentId(open.parentId ?? "");
      }
      d.showModal();
      requestAnimationFrame(() => input.current?.select());
    }
    if (!open && d.open) d.close();
  }, [open, mailboxes]);

  const finish = () => {
    opener.current?.removeAttribute("data-confirm-opener");
    ref.current?.close();
    close();
  };

  const submit = async () => {
    if (!open || busy) return;
    const renaming = open.kind === "rename";
    const parent = renaming ? null : tree.find((r) => r.folder.id === parentId)?.folder;
    const issue = folderNameIssue(name, renaming ? open.folder.delimiter : delimiter, renaming ? open.folder.parentPath === null : !parent);
    if (issue) {
      setProblem(t(`folders.error.${issue}`, { d: delimiter }));
      input.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const folder: Folder = renaming ? await api.renameFolder(open.folder.id, name) : await api.createFolder({ mailboxId, name, ...(parent ? { parentId: parent.id } : {}) });
      refetchFolders(queryClient);
      toast.show({ message: t(renaming ? "folders.renamed" : "folders.created", { name: folder.name }) });
      const after = open.kind === "create" ? open.onCreated : undefined;
      finish();
      after?.(folder);
    } catch (error) {
      setBusy(false);
      setProblem(t(folderErrorKey(error), { d: delimiter }));
      input.current?.focus();
    }
  };

  const renaming = open?.kind === "rename";
  const fixedParent = open?.kind === "create" && open.parentId ? tree.find((r) => r.folder.id === open.parentId)?.folder : undefined;
  const title = renaming ? t("folders.dialog.renameTitle") : fixedParent ? t("folders.dialog.subTitle", { parent: fixedParent.name }) : t("folders.dialog.createTitle");
  const askMailbox = open?.kind === "create" && !open.mailboxId && mailboxes.length > 1;

  return (
    <dialog
      ref={ref}
      data-testid="folder-dialog"
      aria-labelledby={open ? titleId : undefined}
      onClose={() => {
        if (ref.current?.open) return;
        opener.current?.removeAttribute("data-confirm-opener");
        if (useFolderDialog.getState().open) close();
      }}
      className="m-auto w-[min(420px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      {open && (
        <form
          className="flex flex-col gap-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h2 id={titleId} className="font-read text-xl font-semibold">
            {title}
          </h2>
          {askMailbox && (
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t("folders.dialog.mailbox")}</span>
              <select
                data-testid="folder-mailbox"
                value={mailboxId}
                onChange={(e) => {
                  setMailboxId(e.target.value);
                  setParentId("");
                }}
                className={field}
              >
                {mailboxes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.address}
                  </option>
                ))}
              </select>
            </label>
          )}
          {open.kind === "create" && !open.parentId && tree.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t("folders.dialog.parent")}</span>
              <select data-testid="folder-parent" value={parentId} onChange={(e) => setParentId(e.target.value)} className={field}>
                <option value="">{t("folders.dialog.topLevel")}</option>
                {tree.map((r) => (
                  <option key={r.folder.id} value={r.folder.id}>
                    {`${"  ".repeat(r.depth)}${r.folder.name}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t("folders.dialog.name")}</span>
            <input
              ref={input}
              data-testid="folder-name"
              type="text"
              autoComplete="off"
              maxLength={400}
              value={name}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? errorId : undefined}
              onChange={(e) => setName(e.target.value)}
              className={field}
            />
          </label>
          {!renaming && <p className="text-sm text-muted">{t("folders.dialog.server")}</p>}
          {problem && (
            <p id={errorId} role="alert" className="text-danger">
              {problem}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={finish} className={`${button} border border-line hover:bg-hover`}>
              {t("folders.dialog.cancel")}
            </button>
            <button type="submit" data-testid="folder-save" disabled={busy} aria-busy={busy || undefined} className={`${button} bg-ink text-inverse hover:opacity-90 disabled:opacity-60`}>
              {t(renaming ? "folders.dialog.save" : "folders.dialog.create")}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
