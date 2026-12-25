"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useId, useState, type JSX, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { countView, views, type Mailbox, type View } from "../_lib/api";
import { useMailboxCounts, useMailboxes, useScopeCounts, useScopeMailboxes, type MailboxInfo } from "../_lib/use-mailboxes";
import { listHref } from "../_lib/search";
import { groupByDomain, localPartOf } from "../_lib/mailboxes";
import { domainKey, useMailboxGroups } from "../_lib/mailbox-groups";
import { Tooltip } from "./Tooltip";
import { AllMarker, MailboxMarker } from "./MailboxMarker";
import { useMailboxDialog } from "./MailboxDialog";
import { MailboxMenu } from "./MailboxMenu";
import { useApi } from "../_lib/api-context";
import { relativeTime, useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";
import { Icon } from "./Icon";
import { useOpenCompose } from "./Composer";
import { useSettings } from "./SettingsDialog";
import { disablePush } from "../_lib/push";
import { useScheduledSends } from "../_lib/scheduled";
import { SidebarFolders } from "./SidebarFolders";
import { useSyncNow } from "../_lib/sync-now";
import { DROP_CLASS, DROP_VIEWS, useDropTarget, type DropView } from "../_lib/drag-move";

/** Views whose number is a total, not an unread count. */
const TOTAL_VIEWS: ReadonlySet<View> = new Set(["drafts"]);

/**
 * When the mailboxes last synced. A mailbox that is syncing or failing says so in the switcher, by name; the footer
 * then says nothing.
 */
function SyncStatus({ mailboxes: all }: { mailboxes: Mailbox[] }) {
  const { t, locale } = useT();
  // Only when every mailbox is in sync: a global "synced" next to a syncing or failing mailbox would contradict it.
  if (!all.length || all.some((m) => m.syncState !== "ok")) return null;
  const mailboxes = all;
  const oldest = mailboxes.map((m) => m.lastSyncedAt).filter((x): x is string => !!x).sort()[0];
  return oldest ? <span>{t("shell.synced", { time: relativeTime(locale, oldest) })}</span> : null;
}

/**
 * "Preveri novo pošto" (TASK-071): the worker checks the mailboxes on the server now. Spins until they reported back;
 * shown also while a mailbox syncs or fails (the footer line is hidden then, the switcher says why).
 */
function SyncNowButton() {
  const { t } = useT();
  const { checking, check } = useSyncNow();
  return (
    <>
      <Tooltip label={t("sync.now.label")}>
        <button
          type="button"
          aria-label={t("sync.now.label")}
          aria-busy={checking}
          data-sync-now
          onClick={check}
          className="-my-2 -mr-2 ml-auto grid size-11 shrink-0 place-items-center rounded-control text-ink hover:bg-hover md:size-8"
        >
          <span className={checking ? "grid motion-safe:animate-spin" : "grid"} data-spinning={checking || undefined}>
            <Icon name="refresh" size={18} />
          </span>
        </button>
      </Tooltip>
      {/* Announced while it runs; the footer line itself changes when it is done. A live region, not role=status: the
          toast is the page's one status. */}
      <span aria-live="polite" data-sync-now-status className="sr-only">
        {checking ? t("sync.now.checking") : ""}
      </span>
    </>
  );
}

function Account() {
  const { t } = useT();
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  async function signOut() {
    setState("busy");
    // This browser stops getting this account's notifications (a shared computer; TASK-022-5). Best effort.
    await disablePush(api).catch(() => undefined);
    try {
      await api.signOut();
    } catch {
      // The session may still be valid: say so and stay, never pretend the user is signed out.
      setState("failed");
      return;
    }
    queryClient.clear();
    router.replace("/sign-in");
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate" title={me.data?.user.name ?? undefined}>
          {me.data?.user.email}
        </span>
        <button
          type="button"
          disabled={state === "busy"}
          onClick={() => void signOut()}
          className="shrink-0 font-semibold text-ink underline underline-offset-4 disabled:opacity-60"
        >
          {t("shell.signOut")}
        </button>
      </div>
      {state === "failed" && (
        <p role="alert" className="text-danger">
          {t("shell.signOutFailed")}
        </p>
      )}
    </div>
  );
}

function Unread({ n }: { n: number }) {
  const { tn } = useT();
  if (n <= 0) return null;
  return (
    <span className="font-bold tabular-nums">
      <span aria-hidden>{n}</span>
      <span className="sr-only">{tn("list.unread", n)}</span>
    </span>
  );
}

/**
 * A domain group of the switcher (TASK-033-3, TASK-035-2). Its header has two controls: the chevron, a button that
 * opens and closes the group's rows (`aria-expanded`, named "Nabiralniki v <domain>"), and the domain with the sum of
 * its inbox unread counts, a link to the group view (`?domain=`: the mail of all its mailboxes, like All inboxes). No
 * animation (DESIGN.md has no motion beyond hover and the tooltip fade). The 44 px chevron button puts the domain on the
 * rows' text edge; rows are indented 27 px so their squares start there too. The header takes the current look while the
 * group view is shown (`aria-current` on the link) and, collapsed, when the current mailbox is inside (said to screen
 * readers).
 */
function MailboxGroup({ domain, mailboxes, unread, hasCurrent, selected, href, onNavigate, children }: { domain: string; mailboxes: MailboxInfo[]; unread: (m: MailboxInfo) => number; hasCurrent: boolean; selected: boolean; href: string; onNavigate: (() => void) | undefined; children: ReactNode }) {
  const { t } = useT();
  const id = useId();
  const collapsed = useMailboxGroups((s) => s.collapsed.has(domainKey(domain)));
  const toggle = useMailboxGroups((s) => s.toggle);
  const sum = mailboxes.reduce((n, m) => n + unread(m), 0);
  const inside = collapsed && hasCurrent;
  return (
    <li>
      <div
        data-group-header
        data-current={selected || inside || undefined}
        className="flex min-h-11 items-stretch rounded-control data-[current]:rounded-l-none data-[current]:bg-selected data-[current]:shadow-[inset_3px_0_0_var(--dt-color-ink)] md:min-h-10"
      >
        <Tooltip label={t("shell.groupToggle", { domain })}>
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={id}
            aria-label={t("shell.groupToggle", { domain })}
            onClick={() => toggle(domain)}
            className="grid w-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
          >
            <span className={`flex ${collapsed ? "-rotate-90" : ""}`}>
              <Icon name="chevron" size={16} />
            </span>
          </button>
        </Tooltip>
        <Tooltip label={t("shell.groupView", { domain })}>
          <Link
            href={href}
            {...(onNavigate ? { onClick: onNavigate } : {})}
            aria-current={selected ? "true" : undefined}
            className="flex min-w-0 flex-1 items-center gap-x-3 rounded-control py-1.5 pr-3 hover:bg-hover aria-[current=true]:font-bold"
          >
            <span className="min-w-0 flex-1 truncate font-semibold" data-domain>
              {domain}
            </span>
            {inside && <span className="sr-only">{t("shell.groupHasCurrent")}</span>}
            <Unread n={sum} />
          </Link>
        </Tooltip>
      </div>
      <ul id={id} hidden={collapsed} aria-label={domain} className="flex flex-col gap-0.5 pt-0.5 pl-[27px]">
        {children}
      </ul>
    </li>
  );
}

/** `/mail/<view>`, scoped to one mailbox (`?mailbox=`) or a domain group (`?domain=`, TASK-035-2); unified without. */
export const scopeHref = (view: View, scope: { mailboxId?: string | undefined; domain?: string | undefined } = {}) => listHref({ view, ...scope, q: null });

/**
 * The mailbox switcher (TASK-033): "All inboxes" (unified, the default) and each mailbox with its inbox unread count
 * and sync state. Choosing one keeps the current view and scopes every view to that mailbox.
 */
function Mailboxes({ current, mailboxId, domain, onNavigate }: { current: View; mailboxId: string | undefined; domain: string | undefined; onNavigate: (() => void) | undefined }) {
  const { t } = useT();
  const { list } = useMailboxes();
  const api = useApi();
  const counts = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const perMailbox = useMailboxCounts(list.map((m) => m.id));
  const unified = counts.data?.find((c) => c.view === "inbox")?.unreadCount ?? 0;
  const nav = onNavigate ? { onClick: onNavigate } : {};
  const showDialog = useMailboxDialog((s) => s.show);
  const userId = useQuery({ queryKey: ["me"], queryFn: () => api.me() }).data?.user.id;
  const loadGroups = useMailboxGroups((s) => s.load);
  useEffect(() => {
    if (userId) loadGroups(userId);
  }, [userId, loadGroups]);
  // The folder is the page (selected fill); the mailbox is the scope: bold with the ink bar the rows use, no fill.
  const item = "min-h-11 items-center gap-x-3 rounded-control px-3 py-1.5 hover:bg-hover aria-[current=true]:rounded-l-none aria-[current=true]:bg-selected aria-[current=true]:font-bold aria-[current=true]:shadow-[inset_3px_0_0_var(--dt-color-ink)] md:min-h-10";
  // Squares sit in the folder icons' 20 px column, so every label starts on one edge.
  const slot = "flex w-5 shrink-0 justify-center";
  const unreadOf = (id: string) => perMailbox.get(id)?.find((c) => c.view === "inbox")?.unreadCount ?? 0;
  /** One mailbox row; `grouped`: inside a domain group (local part shown, full address in the tooltip). */
  const row = (m: MailboxInfo, grouped: boolean) => {
    const withTip = (link: JSX.Element) => (grouped ? <Tooltip label={m.displayName ? `${m.displayName} · ${m.address}` : m.address}>{link}</Tooltip> : link);
    const unread = unreadOf(m.id);
    return (
      <li key={m.id} className="group/mailbox relative">
        {/* Grid: square, address and count on the first line; the state runs under address and count. Room on the
            right for the row's "⋯" where it is always shown (phones, touch). */}
        {withTip(
          <Link
            href={scopeHref(current, { mailboxId: m.id })}
            {...nav}
            aria-current={m.id === mailboxId || (list.length === 1 && !mailboxId) ? "true" : undefined}
            title={grouped ? undefined : (m.displayName ?? undefined)}
            className={`${item} grid grid-cols-[20px_minmax(0,1fr)_auto] gap-y-0.5 max-md:pr-12 pointer-coarse:pr-12`}
          >
            <span className={slot}>
              <MailboxMarker marker={m.marker} />
            </span>
            {grouped ? (
              // Inside a group only the local part is shown; the accessible name keeps the full address.
              <span className="truncate text-sm">
                <span aria-hidden data-name>
                  {localPartOf(m.address)}
                </span>
                <span className="sr-only">{m.address}</span>
              </span>
            ) : (
              <span className="truncate text-sm" data-name>
                {m.address}
              </span>
            )}
            {/* The count gives way to "⋯" whenever that is shown on desktop (hover, focus, menu open, its confirm open);
                the two never show at once. No transition: they swap instantly. */}
            <span className="md:group-has-[:focus-visible]/mailbox:invisible md:group-hover/mailbox:invisible md:group-has-[[aria-expanded=true]]/mailbox:invisible md:group-has-[[data-confirm-opener]]/mailbox:invisible">
              <Unread n={unread} />
            </span>
            {m.syncState === "syncing" && <span className="col-span-2 col-start-2 text-[13px] font-normal text-muted">{t("shell.mailboxSyncing")}</span>}
            {m.syncState === "error" && (
              <span className="col-span-2 col-start-2 flex items-center gap-1 text-[13px] font-semibold whitespace-nowrap text-danger">
                <Icon name="alert" size={14} />
                {t("shell.mailboxNeedsPassword")}
              </span>
            )}
          </Link>,
        )}
        <MailboxMenu mailbox={m} onNavigate={onNavigate} />
        {/* Not inside the link: its own control, under the state it fixes, on the text edge. */}
        {m.syncState === "error" && (
          // Purged after 7 days paused (TASK-023-3): the tooltip (and its description) says where the mail went.
          <MaybeTip label={m.cachePurged ? t("shell.mailboxCachePurged") : null}>
            <button
              type="button"
              onClick={() => {
                onNavigate?.();
                showDialog({ kind: "password", mailbox: { id: m.id, address: m.address } });
              }}
              aria-label={`${t("mailbox.password.action")}: ${m.address}`}
              className="-mt-1.5 ml-[44px] min-h-8 text-sm font-semibold text-ink underline underline-offset-4 max-md:min-h-11"
            >
              {t("mailbox.password.action")}
            </button>
          </MaybeTip>
        )}
      </li>
    );
  };
  return (
    <nav aria-labelledby="mailboxes-h">
      <h2 id="mailboxes-h" className="mb-1.5 px-3 text-sm font-semibold text-muted">
        {t("shell.mailboxes")}
      </h2>
      <ul className="flex flex-col gap-0.5">
        {list.length > 1 && (
          <li>
            <Link href={scopeHref(current)} {...nav} aria-current={!mailboxId && !domain ? "true" : undefined} className={`${item} flex`}>
              <span className={slot}>
                <AllMarker markers={list.map((m) => m.marker)} />
              </span>
              <span className="min-w-0 flex-1 truncate">{t("shell.allMailboxes")}</span>
              <Unread n={unified} />
            </Link>
          </li>
        )}
        {groupByDomain(list).map((g) =>
          g.mailboxes.length === 1 ? (
            row(g.mailboxes[0]!, false)
          ) : (
            <MailboxGroup
              key={`@${g.domain}`}
              domain={g.domain}
              mailboxes={g.mailboxes}
              unread={(m) => unreadOf(m.id)}
              hasCurrent={g.mailboxes.some((m) => m.id === mailboxId)}
              selected={g.domain === domain}
              href={scopeHref(current, { domain: g.domain })}
              onNavigate={onNavigate}
            >
              {g.mailboxes.map((m) => row(m, true))}
            </MailboxGroup>
          ),
        )}
        <li>
          <button
            type="button"
            onClick={() => {
              onNavigate?.();
              showDialog({ kind: "add" });
            }}
            className={`${item} flex w-full text-left text-sm font-semibold`}
          >
            <span className={slot}>
              <Icon name="plus" size={18} />
            </span>
            {t("mailbox.add")}
          </button>
        </li>
      </ul>
    </nav>
  );
}

/**
 * `searching`: the list shows search results of every folder (TASK-080), so no view is marked current (the header says
 * what is shown); a search in the open view keeps it marked. `current`
 * null: Načrtovano is shown (TASK-065); it is listed below Osnutki while something is scheduled or it is open.
 */
export function Sidebar({ current, mailboxId, domain, folderId, onNavigate, searching = false }: { current: View | null; mailboxId?: string | undefined; domain?: string | undefined; /** The open user folder (TASK-067). */ folderId?: string | undefined; onNavigate?: () => void; searching?: boolean }) {
  const { t } = useT();
  const openCompose = useOpenCompose();
  const { query: mailboxes, list: allMailboxes } = useMailboxes();
  // Counts only for mailboxes the list confirmed (the scope may still be pending, or not the user's). A domain group
  // sums its mailboxes' counts (TASK-035-2). One mailbox or a group has no starred count (starred is not a folder): no
  // number rather than the unified one.
  const inScope = useScopeMailboxes({ mailboxId, domain });
  const counts = useScopeCounts({ mailboxId, domain }, inScope.map((m) => m.id));
  // Unread counts with the Inbox (it is the Inbox's unread threads).
  const countOf = (v: View) => counts?.find((c) => c.view === countView(v));
  const scheduled = useScheduledSends().data ?? [];
  const failedScheduled = scheduled.some((s) => s.state === "failed");

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper text-ink">
      {/* The top (logo, settings, "Novo sporočilo") stays fixed (TASK-046); only the folders and mailboxes below scroll,
          and the footer stays in view at any height (TASK-038). */}
      <div data-testid="sidebar-top" className="flex shrink-0 flex-col gap-4 px-3.5 pt-5 pb-3">
        <div className="flex items-center justify-between gap-2 pl-2.5">
          <Lockup />
          <Tooltip label={t("shell.settings")}>
            <button
              type="button"
              aria-label={t("shell.settings")}
              onClick={() => {
                onNavigate?.();
                useSettings.getState().show();
              }}
              className="-my-2 -mr-1 grid size-11 shrink-0 place-items-center rounded-control text-ink hover:bg-hover md:size-9"
            >
              <Icon name="settings" />
            </button>
          </Tooltip>
        </div>
        <button
          type="button"
          onClick={() => {
            // From one mailbox, a new message starts from it; from All inboxes from the default identity.
            openCompose(mailboxId ? { init: { mailboxId } } : {});
            onNavigate?.();
          }}
          className="flex items-center gap-2.5 rounded-control bg-ink px-4 py-3 font-semibold text-inverse hover:opacity-90"
        >
          <Icon name="compose" />
          {t("shell.compose")}
        </button>
      </div>
      <div data-testid="sidebar-scroll" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-3.5 pt-1 pb-4">
      <nav aria-label={t("shell.folders")}>
        <ul className="flex flex-col gap-0.5">
          {views.map((v) => {
            const c = countOf(v);
            const n = c ? (TOTAL_VIEWS.has(v) ? c.totalCount : c.unreadCount) : 0;
            return (
              <Fragment key={v}>
              <ViewItem view={v}>
                <Link
                  href={scopeHref(v, { mailboxId, domain })}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                  aria-current={v === current && !searching ? "page" : undefined}
                  className="flex items-center gap-3 rounded-control px-3 py-2.5 hover:bg-hover aria-[current=page]:bg-selected aria-[current=page]:font-bold"
                >
                  <Icon name={v} />
                  <span className="flex-1">{t(`view.${v}`)}</span>
                  {n > 0 && (
                    <span className={`tabular-nums ${TOTAL_VIEWS.has(v) ? "text-muted" : "font-bold"}`}>{n}</span>
                  )}
                </Link>
              </ViewItem>
              {v === "drafts" && (scheduled.length > 0 || current === null) && (
                <li>
                  <Link
                    href="/mail/scheduled"
                    {...(onNavigate ? { onClick: onNavigate } : {})}
                    aria-current={current === null && !searching ? "page" : undefined}
                    className="flex items-center gap-3 rounded-control px-3 py-2.5 hover:bg-hover aria-[current=page]:bg-selected aria-[current=page]:font-bold"
                  >
                    <Icon name="scheduled" />
                    <span className="flex-1">{t("view.scheduled")}</span>
                    {scheduled.length > 0 && <span className={`tabular-nums ${failedScheduled ? "font-bold text-danger" : "text-muted"}`}>{scheduled.length}</span>}
                  </Link>
                </li>
              )}
              </Fragment>
            );
          })}
        </ul>
      </nav>


      <Mailboxes current={current === null || current === "folder" ? "inbox" : current} mailboxId={mailboxId} domain={domain} onNavigate={onNavigate} />

      {(mailboxId || domain ? inScope : allMailboxes).length > 0 && <SidebarFolders mailboxes={mailboxId || domain ? inScope : allMailboxes} currentFolder={searching ? undefined : folderId} onNavigate={onNavigate} />}

      </div>
      <div data-testid="sidebar-footer" className="flex shrink-0 flex-col gap-3 border-t border-line px-[26px] pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-sm text-muted">
        {mailboxes.data && mailboxes.data.length > 0 && (
          <div className="flex min-h-5 items-center gap-2">
            <SyncStatus mailboxes={mailboxes.data} />
            <SyncNowButton />
          </div>
        )}
        <Account />
      </div>
    </div>
  );
}

/**
 * A sidebar view's row. Prejeto, Arhiv, Koš and Neželeno also take conversations dragged from the list (TASK-072), where
 * the list offers the matching action; the other views (Drafts, Sent, Starred, Snoozed, Unread) are not folders.
 */
function ViewItem({ view, children }: { view: View; children: ReactNode }) {
  return (DROP_VIEWS as readonly View[]).includes(view) ? <DropViewItem view={view as DropView}>{children}</DropViewItem> : <li>{children}</li>;
}

function DropViewItem({ view, children }: { view: DropView; children: ReactNode }) {
  const { handlers, attrs } = useDropTarget({ kind: "role", view });
  return (
    <li {...handlers} {...attrs} data-drop-view={view} className={DROP_CLASS}>
      {children}
    </li>
  );
}

/** The shared Tooltip around a control when there is something to say, else the control alone. */
function MaybeTip({ label, children }: { label: string | null; children: JSX.Element }) {
  return label ? <Tooltip label={label}>{children}</Tooltip> : children;
}
