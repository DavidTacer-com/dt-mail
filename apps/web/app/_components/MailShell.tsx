"use client";
import { AutoReplyBar, AutoReplySection } from "./AutoReplySection";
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
import { AnnouncementHost } from "./AnnouncementHost";
import { ConfirmDialog } from "./ConfirmDialog";
import { SnoozeDialog } from "./SnoozeDialog";
import { SettingsDialog } from "./SettingsDialog";
import { AiSection } from "./AiSection";
import { AppSendsNotice } from "./AppSendsNotice";
import { ConnectedAppsSection } from "./ConnectedAppsSection";
import { NotificationsSection } from "./NotificationsSection";
import { NudgesSection } from "./Nudges";
import { RulesSection } from "./RulesSection";
import { PushSync } from "./PushSync";
import { IosInstallHint } from "./IosInstallHint";
import { useMailboxes, useScopeCounts, useScopeMailboxes } from "../_lib/use-mailboxes";
import { domainOf } from "../_lib/mailboxes";
import { listHref, SEARCH_DEBOUNCE_MS, searchNavigation } from "../_lib/search";
import { advancePlan, SIDE_BY_SIDE, useListOrder } from "../_lib/open-next";
import { settleUnread, useKept } from "../_lib/unread-view";
import { useSyncNow } from "../_lib/sync-now";
import { ThreadList } from "./ThreadList";
import { ScheduleDialog } from "./ScheduleDialog";
import { FolderDialog } from "./FolderDialog";
import { MoveDialog } from "./MoveDialog";
import { useFolderLists } from "../_lib/folders";
import { ScheduledFailures, ScheduledList } from "./ScheduledList";
import { ThreadView } from "./ThreadView";
import { SendTracker } from "./SendTracker";
import { Toaster } from "./Toaster";
import { AssistantButton, AssistantPanel } from "./AssistantPanel";
import { useAssistant } from "../_lib/assistant";
import { useAiReady } from "../_lib/use-ai";

/** Leaves search: back to the view's list in the same scope (a new history entry, so Back returns to the results). */
function useLeaveSearch(view: View, mailboxId: string | undefined, domain: string | undefined, folder: string | undefined) {
  const router = useRouter();
  return () => {
    router.push(listHref({ view, mailboxId, domain, folder, q: null }));
    requestAnimationFrame(() => document.getElementById("list-title")?.focus());
  };
}

/**
 * Search entry (TASK-020): typing updates the results after a short pause, Enter at once; the query is the URL's `q`
 * (`_lib/search.ts`), so Back/Forward and reload keep it. Escape leaves the search.
 */
function SearchField({ view, mailboxId, domain, folder, className = "" }: { view: View; mailboxId: string | undefined; domain: string | undefined; /** The open user folder (TASK-067): the search stays in it (TASK-080). */ folder: string | undefined; className?: string }) {
  const { t } = useT();
  const router = useRouter();
  const params = useSearchParams();
  const q = params.get("q");
  // Refining keeps "every folder" once chosen (TASK-080); a new search starts in the open view.
  const all = params.get("all") === "1";
  const leave = useLeaveSearch(view, mailboxId, domain, folder);
  const [text, setText] = useState(q ?? "");
  const current = useRef(q);
  current.current = q;
  // The last query this field put in the URL: a change of `q` to anything else came from outside (Back, a link).
  const sent = useRef(q);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (q === sent.current) return;
    sent.current = q;
    clearTimeout(timer.current);
    setText(q ?? "");
  }, [q]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (value: string) => {
    clearTimeout(timer.current);
    const how = searchNavigation(current.current, value);
    if (!how) return;
    sent.current = value;
    router[how](listHref({ view, mailboxId, domain, folder, q: value, all: current.current !== null && all }));
  };
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(text);
      }}
      className={`flex items-center gap-2.5 rounded-control border border-line bg-hover px-3.5 py-2.5 text-muted focus-within:outline-2 focus-within:outline-ink ${className}`}
    >
      <Icon name="search" />
      <label className="contents">
        <span className="sr-only">{t("shell.search")}</span>
        <input
          type="search"
          value={text}
          enterKeyHint="search"
          maxLength={500}
          placeholder={t("shell.search")}
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => go(value), SEARCH_DEBOUNCE_MS);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || current.current === null) return;
            e.preventDefault();
            clearTimeout(timer.current);
            leave();
          }}
          // No native clear button (browser blue, a second ×): the header's × leaves the search.
          className="w-full min-w-0 bg-transparent text-ink outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:appearance-none"
        />
      </label>
    </form>
  );
}

/** Off-canvas sidebar for narrow screens: Escape and the backdrop close it, focus moves in and back. */
function Drawer({ view, mailboxId, domain, folderId }: { view: View | null; mailboxId: string | undefined; domain: string | undefined; folderId: string | undefined }) {
  const { t } = useT();
  // Only a search of every folder unmarks the view (TASK-080): a search in the view stays in it.
  const params = useSearchParams();
  const searching = params.get("q") !== null && params.get("all") === "1";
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
      <div ref={panel} role="dialog" aria-modal="true" aria-label={t("shell.menu")} className="absolute inset-y-0 left-0 w-[min(300px,85vw)] border-r border-line bg-paper pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] shadow-2xl">
        <Sidebar current={view} mailboxId={mailboxId} domain={domain} folderId={folderId} searching={searching} onNavigate={() => setDrawerOpen(false)} />
      </div>
    </div>
  );
}

/**
 * `scopePending`: a mailbox is asked for but the mailbox list is not loaded yet (it may not be the user's). `search`
 * (not null): the list shows search results with their own header and a way out.
 */
function ListPane({ view, mailboxId, domain, folder, openId, openMessageId, scopePending, search, searchAll, onRemove, onClose }: { view: View; mailboxId: string | undefined; domain: string | undefined; /** The user folder shown (`view` folder, TASK-067). */ folder: { id: string; name: string } | undefined; openId: string | undefined; openMessageId: string | undefined; scopePending: boolean; search: string | null; /** The search covers every folder, not only the view (TASK-080). */ searchAll: boolean; onRemove: OnRemove; onClose: () => void }) {
  const { t, tn } = useT();
  const api = useApi();
  const counts = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const { query: mailboxes, byId, list } = useMailboxes();
  const inScope = useScopeMailboxes({ mailboxId, domain });
  const scopeCounts = useScopeCounts({ mailboxId, domain }, inScope.map((m) => m.id));
  const unread = view === "folder" ? 0 : ((scopeCounts ?? []).find((c) => c.view === countView(view))?.unreadCount ?? 0);
  const failed = counts.isError || mailboxes.isError;
  const mailbox = mailboxId ? byId.get(mailboxId) : undefined;
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  const leave = useLeaveSearch(view, mailboxId, domain, folder?.id);
  const viewName = view === "folder" ? (folder?.name ?? t("view.folder")) : t(`view.${view}`);
  // The Unread view keeps what was read in it; "Osveži" settles it (TASK-034b). Shown only while some row is kept.
  const queryClient = useQueryClient();
  const keptRows = useKept((s) => s.rows.size);
  // TASK-071: "Osveži" also checks the server for new mail, as the sidebar's refresh button does.
  const syncNow = useSyncNow();
  return (
    <section aria-labelledby="list-title" className={`min-h-0 flex-col bg-surface md:border-r md:border-line ${openId ? "hidden xl:flex" : "flex"}`}>
      <div className="mx-4 mt-4 mb-2 hidden items-center gap-2 md:flex">
        <SearchField view={view} mailboxId={mailboxId} domain={domain} folder={folder?.id} className="min-w-0 flex-1" />
        <AssistantButton />
      </div>
      <div className="relative">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-4 pb-3 md:px-5 md:pt-2.5">
        <h1 id="list-title" tabIndex={-1} className="font-read text-[26px] font-semibold outline-none">{search !== null ? t(search.trim() ? "search.title" : "search.titleBlank") : viewName}</h1>
        {search !== null ? (
          <Tooltip label={t("search.close")}>
            <button type="button" aria-label={t("search.close")} onClick={leave} className="-mr-2.5 grid size-11 shrink-0 place-items-center self-center rounded-control text-muted hover:bg-hover hover:text-ink">
              <Icon name="close" size={20} />
            </button>
          </Tooltip>
        ) : (
          <span className="flex items-baseline gap-3 text-sm text-muted">
            {unread > 0 && <span>{tn("list.unread", unread)}</span>}
            {view === "unread" && keptRows > 0 && (
              <button type="button" data-refresh aria-label={t("list.refreshLabel")} onClick={() => {
                  settleUnread(queryClient);
                  syncNow.check();
                }} className="-my-2 min-h-11 min-w-11 font-semibold text-ink underline underline-offset-4">
                {t("list.refresh")}
              </button>
            )}
          </span>
        )}
        {/* What was searched, so the header says it without the field (which is out of view on phones when scrolled). */}
        {search !== null && search.trim() && <p className="basis-full truncate text-[15px] text-ink">{t("search.for", { q: search.trim() })}</p>}
        {/* Where the search looks (TASK-080): the open view, or every folder, with the way to the other. */}
        {search !== null && (
          <p className="flex basis-full items-baseline gap-2 text-sm text-muted" data-search-scope>
            <span className="truncate">{searchAll ? t("search.allFolders") : t("search.inView", { view: viewName })}</span>
            <Link href={listHref({ view, mailboxId, domain, folder: folder?.id, q: search, all: !searchAll })} replace className="-my-2 inline-flex min-h-11 shrink-0 items-center font-semibold text-ink underline underline-offset-4">
              {searchAll ? t("search.inView", { view: viewName }) : t("search.everywhere")}
            </Link>
          </p>
        )}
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
            {list.length > 1 && view !== "folder" && (
              <Link href={listHref({ view, q: search, all: searchAll })} className="ml-auto shrink-0 font-semibold text-ink underline underline-offset-4">
                {t("list.allMailboxes")}
              </Link>
            )}
          </span>
        ) : domain ? (
          // A domain group (TASK-035-2): its mailboxes' squares, the domain as the scope and how many mailboxes it holds.
          <span className="flex basis-full items-center gap-2 text-sm text-muted">
            <AllMarker markers={inScope.map((m) => m.marker)} />
            <span className="truncate font-semibold text-ink" data-scope-domain>{domain}</span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{tn("list.groupMailboxes", inScope.length)}</span>
            <Link href={listHref({ view, q: search, all: searchAll })} className="ml-auto shrink-0 font-semibold text-ink underline underline-offset-4">
              {t("list.allMailboxes")}
            </Link>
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
      <AutoReplyBar />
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
      {scopePending || (view === "folder" && !folder) ? (
        <p className="border-t border-line px-5 py-6 text-muted">{t("list.loading")}</p>
      ) : (
        <ThreadList key={`${view}-${folder?.id ?? mailboxId ?? (domain ? `@${domain}` : "all")}-${search === null ? "view" : searchAll ? "search-all" : "search"}`} view={view} mailboxId={mailboxId} domain={domain} folderId={folder?.id} barSlot={barSlot} openId={openId} openMessageId={openMessageId} search={search} searchAll={searchAll} onRemove={onRemove} onClose={onClose} />
      )}
    </section>
  );
}

function ReadingPane({ view, openId, openMessageId, onClose, onRemove, searching, searchAll }: { view: View; openId: string | undefined; openMessageId: string | undefined; onClose: () => void; onRemove: OnRemove; searching: boolean; searchAll: boolean }) {
  const { t } = useT();
  if (openId)
    return (
      <section aria-label={t("read.region")} className="flex min-h-0 min-w-0 flex-col bg-surface">
        <ThreadView key={`${openId}:${openMessageId ?? ""}`} id={openId} messageId={openMessageId} view={view} onClose={onClose} onRemove={onRemove} searching={searching} searchAll={searchAll} />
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

/** Threads that are leaving the list by an action: true when the open one was among them and the shell moved on. */
export type OnRemove = (removed: string[]) => boolean;

/**
 * After an action takes the open conversation out of the list (TASK-035-1): side by side the next thread opens (the
 * one below, else the one above; the empty reading state when none is left), in a single pane the list comes back. The
 * URL follows (`replace`, like closing). Keyboard focus goes to the row of the next thread (`useListOrder.focus`).
 */
function useAdvance(location: { view: View; mailboxId: string | undefined; domain: string | undefined; folder: string | undefined; q: string | null; all: boolean; openId: string | undefined }): OnRemove {
  const router = useRouter();
  return (removed) => {
    const order = useListOrder.getState();
    const plan = advancePlan(order.ids, location.openId, removed, window.matchMedia(SIDE_BY_SIDE).matches);
    if (!plan) return false;
    order.setFocus(plan.focus);
    order.setAdvanced(plan.open);
    order.setAutoOpened(plan.open);
    order.setLeaving(location.openId ?? null);
    router.replace(listHref({ view: location.view, mailboxId: location.mailboxId, domain: location.domain, folder: location.folder, q: location.q, all: location.all, thread: plan.open ?? undefined }));
    return true;
  };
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

/** `scheduled`: the Načrtovano page (TASK-065) instead of a view's list; `view` then only scopes search and the assistant. */
export function MailShell({ view, scheduled = false }: { view: View; scheduled?: boolean }) {
  const { t } = useT();
  const { drawerOpen, setDrawerOpen } = useUi();
  const openCompose = useOpenCompose();
  // A full-screen (phone) or expanded composer is modal: the page behind it cannot be reached.
  const covered = useComposerCoversPage();
  // The assistant's side panel (desktop) takes its width from the panes instead of covering them (TASK-029).
  const panelOpen = useAssistant((s) => s.open);
  const aiReady = useAiReady().ready;
  const assistantOpen = panelOpen && aiReady;
  const params = useSearchParams();
  const asked = params.get("mailbox") ?? undefined;
  // A domain group (TASK-035-2, `?domain=`); a mailbox in the URL wins. Domains compare lower case.
  const askedDomain = asked ? undefined : params.get("domain")?.trim().toLowerCase() || undefined;
  const openId = params.get("thread") ?? undefined;
  // One message of the open conversation (TASK-051): chosen in the list's expanded conversation.
  const openMessageId = openId ? (params.get("message") ?? undefined) : undefined;
  const search = params.get("q");
  // TASK-080: the search covers the open view unless `all=1` widens it to every folder.
  const searchAll = search !== null && params.get("all") === "1";
  // A user folder (TASK-067, `/mail/folder?mailbox=&folder=`): the mailbox scopes it.
  const askedFolder = view === "folder" ? (params.get("folder") ?? undefined) : undefined;
  const router = useRouter();
  const { query: mailboxes } = useMailboxes();
  // A mailbox that is not (or no longer) the user's: back to All inboxes instead of a list that cannot load.
  const unknownMailbox =
    (!!asked && !!mailboxes.data && !mailboxes.data.some((m) => m.id === asked)) ||
    (!!askedDomain && !!mailboxes.data && !mailboxes.data.some((m) => domainOf(m.address) === askedDomain));
  useSyncFinished(mailboxes.data);
  useLiveSync();
  const scopePending = (!!asked || !!askedDomain) && !mailboxes.data;
  // Links and Back keep the asked scope while it is pending; data is only requested once it is confirmed.
  const mailboxId = unknownMailbox ? undefined : asked;
  const domain = unknownMailbox ? undefined : askedDomain;
  const folderLists = useFolderLists(mailboxId && askedFolder ? [mailboxId] : []);
  const folderList = mailboxId ? folderLists.get(mailboxId) : undefined;
  const folder = askedFolder ? folderList?.find((f) => f.id === askedFolder && f.manageable) : undefined;
  // A folder that is not (or no longer) there — deleted, another mailbox's — goes back to the mailbox's Inbox.
  const unknownFolder = view === "folder" && (!askedFolder || !asked || (!!folderList && !folder));
  useEffect(() => {
    if (unknownFolder && mailboxes.data) router.replace(listHref({ view: "inbox", mailboxId, q: null }));
  }, [unknownFolder, mailboxes.data, router, mailboxId]);
  useEffect(() => {
    if (unknownMailbox) router.replace(listHref({ view, q: search, all: searchAll, thread: openId, message: openMessageId }));
  }, [unknownMailbox, router, view, openId, openMessageId, search, searchAll]);
  // Replace, not push: browser Back after closing must not reopen the conversation. Search results stay.
  const closeThread = () => router.replace(listHref({ view, mailboxId, domain, folder: folder?.id, q: search, all: searchAll }));
  const advance = useAdvance({ view, mailboxId, domain, folder: folder?.id, q: search, all: searchAll, openId });
  // Once the URL names another conversation (or none), the one left behind may fetch again if it is opened later.
  useEffect(() => {
    const order = useListOrder.getState();
    if (order.leaving && order.leaving !== openId) order.setLeaving(null);
  }, [openId]);
  if (useRequireSession()) return null;
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-ink focus:px-4 focus:py-2 focus:text-inverse">
        {t("shell.skip")}
      </a>
      <div inert={drawerOpen || covered} className={`relative grid h-dvh grid-rows-[auto_minmax(0,1fr)] overflow-hidden pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:grid-cols-[248px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] ${assistantOpen ? "md:pr-[400px]" : ""}`}>
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-surface px-4 py-3 md:hidden">
          <Tooltip label={t("shell.menu")}><button type="button" aria-label={t("shell.menu")} onClick={() => setDrawerOpen(true)} className="-m-2 p-2">
            <Icon name="menu" />
          </button></Tooltip>
          <SearchField view={view} mailboxId={mailboxId} domain={domain} folder={folder?.id} className="flex-1 border-transparent" />
          <AssistantButton className="-mx-1.5" />
          <DtMark />
        </header>
        <aside className="hidden min-h-0 overflow-hidden md:block">
          <Sidebar current={scheduled ? null : view} mailboxId={mailboxId} domain={domain} folderId={folder?.id} searching={searchAll} />
        </aside>
        {/* The list's keys (TASK-021b) work in both panes: `data-list-keys` marks where they apply. */}
        <main id="main" tabIndex={-1} data-list-keys className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden outline-none xl:grid-cols-[minmax(360px,440px)_minmax(0,1fr)]">
          {scheduled && search === null ? (
            <ScheduledList />
          ) : (
            <>
              <ListPane view={view} mailboxId={mailboxId} domain={domain} folder={folder} openId={openId} openMessageId={openMessageId} scopePending={scopePending} search={search} searchAll={searchAll} onRemove={advance} onClose={closeThread} />
              <ReadingPane view={view} openId={openId} openMessageId={openMessageId} onClose={closeThread} onRemove={advance} searching={search !== null} searchAll={searchAll} />
            </>
          )}
        </main>
      </div>
      <Drawer view={scheduled ? null : view} mailboxId={mailboxId} domain={domain} folderId={folder?.id} />
      <MailboxDialog />
      <ConfirmDialog />
      <SnoozeDialog />
      <FolderDialog />
      <MoveDialog />
      <ScheduleDialog />
      <ScheduledFailures />
      <AnnouncementHost />
      <SettingsDialog>
        <NotificationsSection />
        <AutoReplySection />
        <NudgesSection />
        <RulesSection />
        <AiSection />
        <ConnectedAppsSection />
      </SettingsDialog>
      <PushSync />
      <IosInstallHint />
      <AssistantPanel view={view} mailboxId={mailboxId} domain={domain} />
      <ComposeDock />
      <Toaster />
      <SendTracker />
      <AppSendsNotice />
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
