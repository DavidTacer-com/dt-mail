"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { Folder } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { folderHref, folderTree, useDeleteFolder, useFolderDialog, useFolderLists } from "../_lib/folders";
import { DROP_CLASS, SPRING_OPEN_MS, useDragMove, useDropTarget } from "../_lib/drag-move";
import { useFoldersSection } from "../_lib/folders-section";
import { useT } from "../_lib/i18n";
import { DISMISS_OVERLAYS_EVENT } from "../_lib/outside-nav";
import type { MailboxInfo } from "../_lib/use-mailboxes";
import { useConfirm } from "./ConfirmDialog";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

/**
 * "Moje mape" in the sidebar (TASK-067): the user folders of the mailboxes in scope (one mailbox, a domain group, or all;
 * under each mailbox's address when there are several), as a tree, with their unread counts, and "Nova mapa". Each
 * folder has a "⋯" disclosure (Nova podmapa, Preimenuj, Izbriši mapo), shown on hover and focus on desktop and always on
 * touch screens, like a mailbox row's. Role folders are the views above and are never listed here.
 *
 * The heading is a disclosure button (TASK-069): collapsed, the folder list and "Nova mapa" are hidden, the heading says
 * the unread sum of the hidden folders, and the folder being shown stays listed (its row alone) so the user still sees
 * where they are. Remembered per user on this device (`useFoldersSection`), expanded by default.
 */
const item = "flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left font-semibold text-ink hover:bg-hover md:min-h-10";

export function SidebarFolders({ mailboxes, currentFolder, onNavigate }: { mailboxes: MailboxInfo[]; currentFolder: string | undefined; onNavigate: (() => void) | undefined }) {
  const { t, tn } = useT();
  const lists = useFolderLists(mailboxes.map((m) => m.id));
  const show = useFolderDialog((s) => s.show);
  const several = mailboxes.length > 1;
  const groups = mailboxes.map((m) => ({ mailbox: m, rows: folderTree(lists.get(m.id) ?? []) }));
  const api = useApi();
  const userId = useQuery({ queryKey: ["me"], queryFn: () => api.me() }).data?.user.id;
  const load = useFoldersSection((s) => s.load);
  const stored = useFoldersSection((s) => s.collapsed);
  const toggle = useFoldersSection((s) => s.toggle);
  // A drag resting on the collapsed heading opens the section until the drag ends (TASK-072); the stored choice is kept.
  const dragging = useDragMove((s) => s.session !== null);
  const [sprung, setSprung] = useState(false);
  const spring = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Enters minus leaves (the heading's children fire their own, and `relatedTarget` is null in Chromium).
  const headingDepth = useRef(0);
  const stopSpring = () => {
    headingDepth.current = 0;
    clearTimeout(spring.current);
    spring.current = undefined;
  };
  useEffect(() => {
    if (dragging) return;
    stopSpring();
    setSprung(false);
  }, [dragging]);
  useEffect(() => stopSpring, []);
  const collapsed = stored && !sprung;
  useEffect(() => {
    if (userId) load(userId);
  }, [userId, load]);
  const listId = useId();
  const all = groups.flatMap((g) => g.rows);
  const unread = all.reduce((n, r) => n + r.folder.unreadCount, 0);
  const shown = all.find((r) => r.folder.id === currentFolder);
  return (
    <nav aria-labelledby="folders-h" data-testid="sidebar-folders">
      <h2 id="folders-h" className="mb-1.5 text-sm font-semibold text-muted">
        <button
          type="button"
          data-testid="folders-toggle"
          aria-expanded={!collapsed}
          aria-controls={listId}
          onClick={toggle}
          onDragEnter={() => {
            headingDepth.current++;
            if (!dragging || !stored || sprung || spring.current) return;
            spring.current = setTimeout(() => setSprung(true), SPRING_OPEN_MS);
          }}
          onDragLeave={() => {
            headingDepth.current = Math.max(0, headingDepth.current - 1);
            if (headingDepth.current === 0) stopSpring();
          }}
          className="flex min-h-11 w-full items-center gap-x-1.5 rounded-control px-3 text-left hover:bg-hover hover:text-ink md:min-h-8"
        >
          <span className={`flex ${collapsed ? "-rotate-90" : ""}`} aria-hidden>
            <Icon name="chevron" size={16} />
          </span>
          <span className="min-w-0 flex-1 truncate">{t("folders.heading")}</span>
          {collapsed && unread > 0 && (
            <span className="tabular-nums" data-testid="folders-unread">
              <span aria-hidden>{unread}</span>
              <span className="sr-only">{tn("list.unread", unread)}</span>
            </span>
          )}
        </button>
      </h2>
      {collapsed && shown && (
        // The folder being shown stays visible while the section is collapsed, so the user is not lost.
        <ul className="flex flex-col gap-0.5" data-testid="folders-current">
          <FolderRowItem folder={shown.folder} depth={0} current onNavigate={onNavigate} />
        </ul>
      )}
      <ul id={listId} hidden={collapsed} className="flex flex-col gap-0.5">
        {groups.map(({ mailbox, rows }) =>
          several ? (
            rows.length > 0 && (
              <li key={mailbox.id}>
                <p className="truncate px-3 pt-1.5 text-[13px] text-muted" title={mailbox.address}>
                  {mailbox.address}
                </p>
                <ul aria-label={mailbox.address} className="flex flex-col gap-0.5">
                  {rows.map((r) => (
                    <FolderRowItem key={r.folder.id} folder={r.folder} depth={r.depth} current={r.folder.id === currentFolder} onNavigate={onNavigate} />
                  ))}
                </ul>
              </li>
            )
          ) : (
            rows.map((r) => <FolderRowItem key={r.folder.id} folder={r.folder} depth={r.depth} current={r.folder.id === currentFolder} onNavigate={onNavigate} />)
          ),
        )}
        <li>
          <button
            type="button"
            data-testid="folder-new"
            onClick={() => {
              onNavigate?.();
              show({ kind: "create", mailboxId: several ? undefined : mailboxes[0]?.id });
            }}
            className="flex min-h-11 w-full items-center gap-x-3 rounded-control px-3 py-1.5 text-left text-sm font-semibold hover:bg-hover md:min-h-10"
          >
            <span className="flex w-5 shrink-0 justify-center">
              <Icon name="plus" size={18} />
            </span>
            {t("folders.new")}
          </button>
        </li>
      </ul>
    </nav>
  );
}

function FolderRowItem({ folder, depth, current, onNavigate }: { folder: Folder; depth: number; current: boolean; onNavigate: (() => void) | undefined }) {
  const { tn } = useT();
  // A conversation dragged from the list drops on its mailbox's folder (TASK-072).
  const { handlers, attrs } = useDropTarget({ kind: "folder", folder });
  return (
    <li {...handlers} {...attrs} className={`group/folder relative ${DROP_CLASS}`} data-folder-row={folder.id}>
      <Link
        href={folderHref(folder)}
        {...(onNavigate ? { onClick: onNavigate } : {})}
        aria-current={current ? "page" : undefined}
        style={{ paddingLeft: `${12 + depth * 18}px` }}
        className="flex min-h-11 items-center gap-3 rounded-control py-1.5 pr-12 hover:bg-hover aria-[current=page]:bg-selected aria-[current=page]:font-bold md:min-h-10"
      >
        <Icon name="folder" />
        <span className="min-w-0 flex-1 truncate" data-folder-name>
          {folder.name}
        </span>
        {folder.unreadCount > 0 && (
          <span className="font-bold tabular-nums md:group-hover/folder:invisible md:group-has-[:focus-visible]/folder:invisible md:group-has-[[aria-expanded=true]]/folder:invisible">
            <span aria-hidden>{folder.unreadCount}</span>
            <span className="sr-only">{tn("list.unread", folder.unreadCount)}</span>
          </span>
        )}
      </Link>
      <FolderMenu folder={folder} onNavigate={onNavigate} />
    </li>
  );
}

/** The "⋯" of a folder row: a disclosure, not an ARIA menu (as the mailbox row's). Escape, outside click, blur close it. */
function FolderMenu({ folder, onNavigate }: { folder: Folder; onNavigate: (() => void) | undefined }) {
  const { t } = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const show = useFolderDialog((s) => s.show);
  const ask = useConfirm((s) => s.ask);
  const remove = useDeleteFolder((f) => router.push(folderHref(f)));

  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener(DISMISS_OVERLAYS_EVENT, close);
    return () => window.removeEventListener(DISMISS_OVERLAYS_EVENT, close);
  }, []);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }));
    const outside = (e: PointerEvent) => {
      const row = button.current?.closest("li");
      if (row && !row.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);

  const then = (run: () => void) => () => {
    setOpen(false);
    onNavigate?.();
    button.current?.focus();
    run();
  };
  return (
    <div
      className="contents"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <Tooltip label={t("folders.menu", { name: folder.name })}>
        <button
          ref={button}
          type="button"
          data-folder-menu
          aria-label={t("folders.menu", { name: folder.name })}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="absolute top-0 right-0 grid size-11 place-items-center rounded-control text-muted opacity-0 group-hover/folder:opacity-100 hover:bg-selected hover:text-ink focus-visible:opacity-100 aria-expanded:bg-selected aria-expanded:text-ink aria-expanded:opacity-100 data-confirm-opener:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100 md:size-10"
        >
          <Icon name="more" size={18} />
        </button>
      </Tooltip>
      {open && (
        <div ref={panel} id={panelId} className="absolute inset-x-0 top-12 z-20 rounded-control border border-line bg-surface p-1 text-sm shadow-lg md:top-11">
          <button type="button" onClick={then(() => show({ kind: "create", mailboxId: folder.mailboxId, parentId: folder.id }))} className={item}>
            <Icon name="plus" size={18} />
            {t("folders.newSub")}
          </button>
          <button type="button" onClick={then(() => show({ kind: "rename", folder }))} className={item}>
            <Icon name="compose" size={18} />
            {t("folders.rename")}
          </button>
          <button
            type="button"
            onClick={then(() =>
              ask({
                title: t("folders.confirm.title", { name: folder.name }),
                keepTogether: folder.name,
                body: t("folders.confirm.body"),
                confirmLabel: t("folders.confirm.confirm"),
                onConfirm: () => void remove(folder),
              }),
            )}
            className={item}
          >
            <Icon name="trash" size={18} />
            {t("folders.delete")}
          </button>
        </div>
      )}
    </div>
  );
}
