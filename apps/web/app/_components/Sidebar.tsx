"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { views, type Mailbox, type View } from "../_lib/api";
import { useMailboxCounts, useMailboxes } from "../_lib/use-mailboxes";
import { AllMarker, MailboxMarker } from "./MailboxMarker";
import { useMailboxDialog } from "./MailboxDialog";
import { useApi } from "../_lib/api-context";
import { relativeTime, useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";
import { Icon } from "./Icon";
import { useOpenCompose } from "./Composer";
import { Preferences } from "./Preferences";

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

function Account() {
  const { t } = useT();
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  async function signOut() {
    setState("busy");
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
    <div className="flex flex-col gap-1 border-t border-line pt-3">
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

/** `/mail/<view>`, scoped to one mailbox with `?mailbox=` (unified without it). */
export const scopeHref = (view: View, mailboxId?: string) => `/mail/${view}${mailboxId ? `?${new URLSearchParams({ mailbox: mailboxId })}` : ""}`;

/**
 * The mailbox switcher (TASK-033): "All inboxes" (unified, the default) and each mailbox with its inbox unread count
 * and sync state. Choosing one keeps the current view and scopes every view to that mailbox.
 */
function Mailboxes({ current, mailboxId, onNavigate }: { current: View; mailboxId: string | undefined; onNavigate: (() => void) | undefined }) {
  const { t } = useT();
  const { list } = useMailboxes();
  const api = useApi();
  const counts = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const perMailbox = useMailboxCounts(list.map((m) => m.id));
  const unified = counts.data?.find((c) => c.view === "inbox")?.unreadCount ?? 0;
  const nav = onNavigate ? { onClick: onNavigate } : {};
  const showDialog = useMailboxDialog((s) => s.show);
  // The folder is the page (selected fill); the mailbox is the scope: bold with the ink bar the rows use, no fill.
  const item = "min-h-11 items-center gap-x-3 rounded-control px-3 py-2 hover:bg-hover aria-[current=true]:rounded-l-none aria-[current=true]:font-bold aria-[current=true]:shadow-[inset_3px_0_0_var(--dt-color-ink)]";
  // Squares sit in the folder icons' 20 px column, so every label starts on one edge.
  const slot = "flex w-5 shrink-0 justify-center";
  return (
    <nav aria-labelledby="mailboxes-h">
      <h2 id="mailboxes-h" className="mb-1.5 px-3 text-sm font-semibold text-muted">
        {t("shell.mailboxes")}
      </h2>
      <ul className="flex flex-col gap-0.5">
        {list.length > 1 && (
          <li>
            <Link href={scopeHref(current)} {...nav} aria-current={!mailboxId ? "true" : undefined} className={`${item} flex`}>
              <span className={slot}>
                <AllMarker markers={list.map((m) => m.marker)} />
              </span>
              <span className="min-w-0 flex-1 truncate">{t("shell.allMailboxes")}</span>
              <Unread n={unified} />
            </Link>
          </li>
        )}
        {list.map((m) => {
          const unread = perMailbox.get(m.id)?.find((c) => c.view === "inbox")?.unreadCount ?? 0;
          return (
            <li key={m.id}>
              {/* Grid: square, address and count on the first line; the state runs under address and count. */}
              <Link href={scopeHref(current, m.id)} {...nav} aria-current={m.id === mailboxId || (list.length === 1 && !mailboxId) ? "true" : undefined} title={m.displayName ?? undefined} className={`${item} grid grid-cols-[20px_minmax(0,1fr)_auto] gap-y-0.5`}>
                <span className={slot}>
                  <MailboxMarker marker={m.marker} />
                </span>
                <span className="truncate text-sm">{m.address}</span>
                <Unread n={unread} />
                {m.syncState === "syncing" && <span className="col-span-2 col-start-2 text-[13px] font-normal text-muted">{t("shell.mailboxSyncing")}</span>}
                {m.syncState === "error" && (
                  <span className="col-span-2 col-start-2 flex items-center gap-1 text-[13px] font-semibold whitespace-nowrap text-danger">
                    <Icon name="alert" size={14} />
                    {t("shell.mailboxNeedsPassword")}
                  </span>
                )}
              </Link>
              {/* Not inside the link: its own control, under the state it fixes, on the text edge. */}
              {m.syncState === "error" && (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.();
                    showDialog({ kind: "password", mailbox: { id: m.id, address: m.address } });
                  }}
                  aria-label={`${t("mailbox.password.action")}: ${m.address}`}
                  className="-mt-1 mb-1 ml-[44px] min-h-9 text-sm font-semibold text-ink underline underline-offset-4"
                >
                  {t("mailbox.password.action")}
                </button>
              )}
            </li>
          );
        })}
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

export function Sidebar({ current, mailboxId, onNavigate }: { current: View; mailboxId?: string | undefined; onNavigate?: () => void }) {
  const { t } = useT();
  const api = useApi();
  const openCompose = useOpenCompose();
  const unified = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const { query: mailboxes, byId } = useMailboxes();
  // Counts only for a mailbox the list confirmed (the scope may still be pending, or not the user's).
  const scoped = useMailboxCounts(mailboxId && byId.has(mailboxId) ? [mailboxId] : []);
  // One mailbox has no starred count (starred is not a folder): no number rather than the unified one.
  const counts = mailboxId ? scoped.get(mailboxId) : unified.data;
  const countOf = (v: View) => counts?.find((c) => c.view === v);

  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-paper px-3.5 pt-5 pb-6 text-ink">
      <div className="px-2.5 pt-1">
        <Lockup />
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

      <nav aria-label={t("shell.folders")}>
        <ul className="flex flex-col gap-0.5">
          {views.map((v) => {
            const c = countOf(v);
            const n = c ? (TOTAL_VIEWS.has(v) ? c.totalCount : c.unreadCount) : 0;
            return (
              <li key={v}>
                <Link
                  href={scopeHref(v, mailboxId)}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                  aria-current={v === current ? "page" : undefined}
                  className="flex items-center gap-3 rounded-control px-3 py-2.5 hover:bg-hover aria-[current=page]:bg-selected aria-[current=page]:font-bold"
                >
                  <Icon name={v} />
                  <span className="flex-1">{t(`view.${v}`)}</span>
                  {n > 0 && (
                    <span className={`tabular-nums ${TOTAL_VIEWS.has(v) ? "text-muted" : "font-bold"}`}>{n}</span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <Mailboxes current={current} mailboxId={mailboxId} onNavigate={onNavigate} />

      {/* The foot stays in view at the bottom; the nav and the mailboxes scroll under it when they are long, fading out
          above it so it is clear that there is more. */}
      <div className="sticky bottom-0 z-10 -mx-3.5 mt-auto -mb-6 flex flex-col gap-3 bg-paper px-[26px] pt-4 pb-6 text-sm text-muted before:pointer-events-none before:absolute before:inset-x-0 before:-top-8 before:h-8 before:bg-gradient-to-t before:from-paper before:to-transparent">
        {mailboxes.data && <SyncStatus mailboxes={mailboxes.data} />}
        <Preferences />
        <Account />
      </div>
    </div>
  );
}
