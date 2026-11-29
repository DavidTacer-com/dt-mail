"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { countView, type Mailbox, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useRequireSession } from "../_lib/auth";
import { useLiveSync } from "../_lib/use-live-sync";
import { useUi } from "../_lib/ui-store";
import { DtMark } from "./BrandMark";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";
import { ComposeDock, useComposerCoversPage, useOpenCompose } from "./Composer";
import { Sidebar } from "./Sidebar";
import { AllMarker, MailboxMarker } from "./MailboxMarker";
import { MailboxDialog } from "./MailboxDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { useMailboxCounts, useMailboxes } from "../_lib/use-mailboxes";
import { ThreadList } from "./ThreadList";
import { ThreadView } from "./ThreadView";
import { SendTracker } from "./SendTracker";
import { Toaster } from "./Toaster";

/** Search entry; the search itself arrives with TASK-020. */
function SearchField({ className = "" }: { className?: string }) {
  const { t } = useT();
  return (
    <label className={`flex items-center gap-2.5 rounded-control border border-line bg-hover px-3.5 py-2.5 text-muted focus-within:outline-2 focus-within:outline-ink ${className}`}>
      <Icon name="search" />
      <span className="sr-only">{t("shell.search")}</span>
      <input type="search" placeholder={t("shell.search")} className="w-full min-w-0 bg-transparent text-ink outline-none placeholder:text-muted" />
    </label>
  );
}

/** Off-canvas sidebar for narrow screens: Escape and the backdrop close it, focus moves in and back. */
function Drawer({ view, mailboxId }: { view: View; mailboxId: string | undefined }) {
  const { t } = useT();
  const { drawerOpen, setDrawerOpen } = useUi();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!drawerOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawerOpen(false);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [drawerOpen, setDrawerOpen]);
  if (!drawerOpen) return null;
  return (
    <div className="fixed inset-0 z-30 md:hidden">
      <button type="button" aria-label={t("shell.closeMenu")} className="absolute inset-0 bg-[rgb(30_28_23/0.45)] dark:bg-black/60" onClick={() => setDrawerOpen(false)} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={t("shell.menu")} className="absolute inset-y-0 left-0 w-[min(300px,85vw)] border-r border-line shadow-2xl">
        <Sidebar current={view} mailboxId={mailboxId} onNavigate={() => setDrawerOpen(false)} />
      </div>
    </div>
  );
}

/** `scopePending`: a mailbox is asked for but the mailbox list is not loaded yet (it may not be the user's). */
function ListPane({ view, mailboxId, openId, scopePending }: { view: View; mailboxId: string | undefined; openId: string | undefined; scopePending: boolean }) {
  const { t, tn } = useT();
  const api = useApi();
  const counts = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const { query: mailboxes, byId, list } = useMailboxes();
  const scoped = useMailboxCounts(mailboxId && byId.has(mailboxId) ? [mailboxId] : []);
  const unread = ((mailboxId ? scoped.get(mailboxId) : counts.data) ?? []).find((c) => c.view === countView(view))?.unreadCount ?? 0;
  const failed = counts.isError || mailboxes.isError;
  const mailbox = mailboxId ? byId.get(mailboxId) : undefined;
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  return (
    <section aria-labelledby="list-title" className={`min-h-0 flex-col bg-surface md:border-r md:border-line ${openId ? "hidden xl:flex" : "flex"}`}>
      <SearchField className="mx-4 mt-4 mb-2 hidden md:flex" />
      <div className="relative">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-4 pb-3 md:px-5 md:pt-2.5">
        <h1 id="list-title" tabIndex={-1} className="font-read text-[26px] font-semibold outline-none">{t(`view.${view}`)}</h1>
        {unread > 0 && <span className="text-sm text-muted">{tn("list.unread", unread)}</span>}
        {/* The scope, always under the title (also on phones, where the switcher is in the drawer). */}
        {mailbox ? (
          <span className="flex basis-full items-center gap-2 text-sm text-muted">
            <MailboxMarker marker={mailbox.marker} />
            <span className="truncate">{mailbox.address}</span>
            {mailbox.syncState === "syncing" && (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0">{t("shell.mailboxSyncing")}</span>
              </>
            )}
            {list.length > 1 && (
              <Link href={`/mail/${view}`} className="ml-auto shrink-0 font-semibold text-ink underline underline-offset-4">
                {t("list.allMailboxes")}
              </Link>
            )}
          </span>
        ) : (
          list.length > 1 && (
            <span className="flex basis-full items-center gap-2 text-sm text-muted">
              <AllMarker markers={list.map((m) => m.marker)} />
              <span className="truncate">{t("list.allMailboxes")}</span>
            </span>
          )
        )}
      </header>
      {/* The bulk bar covers the header while a selection exists (portal from ThreadList); empty otherwise. */}
      <div ref={setBarSlot} className="absolute inset-0 empty:hidden" />
      </div>
      {failed && (
        <div role="alert" className="border-t border-line px-5 py-4">
          <p className="text-danger">{t("shell.loadError")}</p>
          <button
            type="button"
            className="mt-2 font-semibold underline underline-offset-4"
            onClick={() => {
              void counts.refetch();
              void mailboxes.refetch();
            }}
          >
            {t("shell.retry")}
          </button>
        </div>
      )}
      {scopePending ? (
        <p className="border-t border-line px-5 py-6 text-muted">{t("list.loading")}</p>
      ) : (
        <ThreadList key={`${view}-${mailboxId ?? "all"}`} view={view} mailboxId={mailboxId} barSlot={barSlot} openId={openId} />
      )}
    </section>
  );
}

function ReadingPane({ view, openId, onClose }: { view: View; openId: string | undefined; onClose: () => void }) {
  const { t } = useT();
  if (openId)
    return (
      <section aria-label={t("read.region")} className="flex min-h-0 flex-col bg-surface">
        <ThreadView key={openId} id={openId} view={view} onClose={onClose} />
      </section>
    );
  return (
    <section aria-label={t("read.empty.title")} className="hidden min-h-0 flex-col items-center justify-center gap-2 bg-surface p-12 text-center xl:flex">
      <Icon name="read" size={32} />
      <h2 className="font-read text-xl font-semibold">{t("read.empty.title")}</h2>
      <p className="text-muted">{t("read.empty.body")}</p>
    </section>
  );
}

/**
 * A mailbox that finishes its first sync (or resumes after a new password) brings its mail: lists and counts are
 * refetched then. The mailbox list is polled while one is syncing (`useMailboxes`); other changes arrive live (`useLiveSync`).
 */
function useSyncFinished(mailboxes: Mailbox[] | undefined) {
  const queryClient = useQueryClient();
  const syncing = useRef(new Set<string>());
  useEffect(() => {
    if (!mailboxes) return;
    const now = new Set(mailboxes.filter((m) => m.syncState === "syncing").map((m) => m.id));
    const finished = [...syncing.current].some((id) => !now.has(id));
    syncing.current = now;
    if (finished) for (const key of ["threads", "views", "folders", "identities"]) void queryClient.invalidateQueries({ queryKey: [key] });
  }, [mailboxes, queryClient]);
}

export function MailShell({ view }: { view: View }) {
  const { t } = useT();
  const { drawerOpen, setDrawerOpen } = useUi();
  const openCompose = useOpenCompose();
  // A full-screen (phone) or expanded composer is modal: the page behind it cannot be reached.
  const covered = useComposerCoversPage();
  const params = useSearchParams();
  const asked = params.get("mailbox") ?? undefined;
  const openId = params.get("thread") ?? undefined;
  const router = useRouter();
  const { query: mailboxes } = useMailboxes();
  // A mailbox that is not (or no longer) the user's: back to All inboxes instead of a list that cannot load.
  const unknownMailbox = !!asked && !!mailboxes.data && !mailboxes.data.some((m) => m.id === asked);
  useSyncFinished(mailboxes.data);
  useLiveSync();
  const scopePending = !!asked && !mailboxes.data;
  // Links and Back keep the asked scope while it is pending; data is only requested once it is confirmed.
  const mailboxId = unknownMailbox ? undefined : asked;
  useEffect(() => {
    if (unknownMailbox) router.replace(`/mail/${view}${openId ? `?${new URLSearchParams({ thread: openId })}` : ""}`);
  }, [unknownMailbox, router, view, openId]);
  // Replace, not push: browser Back after closing must not reopen the conversation.
  const closeThread = () => {
    const q = mailboxId ? `?${new URLSearchParams({ mailbox: mailboxId })}` : "";
    router.replace(`/mail/${view}${q}`);
  };
  if (useRequireSession()) return null;
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-ink focus:px-4 focus:py-2 focus:text-inverse">
        {t("shell.skip")}
      </a>
      <div inert={drawerOpen || covered} className="grid h-dvh grid-rows-[auto_1fr] md:grid-cols-[248px_1fr] md:grid-rows-1">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-surface px-4 py-3 md:hidden">
          <Tooltip label={t("shell.menu")}><button type="button" aria-label={t("shell.menu")} onClick={() => setDrawerOpen(true)} className="-m-2 p-2">
            <Icon name="menu" />
          </button></Tooltip>
          <SearchField className="flex-1 border-transparent" />
          <DtMark />
        </header>
        <aside className="hidden min-h-0 md:block">
          <Sidebar current={view} mailboxId={mailboxId} />
        </aside>
        <main id="main" tabIndex={-1} className="grid min-h-0 outline-none xl:grid-cols-[minmax(360px,440px)_1fr]">
          <ListPane view={view} mailboxId={mailboxId} openId={openId} scopePending={scopePending} />
          <ReadingPane view={view} openId={openId} onClose={closeThread} />
        </main>
      </div>
      <Drawer view={view} mailboxId={mailboxId} />
      <MailboxDialog />
      <ConfirmDialog />
      <ComposeDock />
      <Toaster />
      <SendTracker />
      <button
        type="button"
        inert={drawerOpen || covered}
        onClick={() => openCompose(mailboxId ? { init: { mailboxId } } : {})}
        className="fixed right-4 bottom-5 z-10 flex items-center gap-2.5 rounded-control bg-ink px-5 py-4 font-bold text-inverse shadow-lg md:hidden"
      >
        <Icon name="compose" />
        {t("shell.composeShort")}
      </button>
    </>
  );
}
