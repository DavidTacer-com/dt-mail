"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { views, type Mailbox, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useCompose } from "../_lib/compose-store";
import { relativeTime, useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";
import { Icon } from "./Icon";
import { Preferences } from "./Preferences";

/** Views whose number is a total, not an unread count. */
const TOTAL_VIEWS: ReadonlySet<View> = new Set(["drafts"]);

function SyncStatus({ mailboxes }: { mailboxes: Mailbox[] }) {
  const { t, locale } = useT();
  if (mailboxes.some((m) => m.syncState === "error")) return <span className="text-danger">{t("shell.syncError")}</span>;
  if (mailboxes.some((m) => m.syncState === "syncing")) return <span>{t("shell.syncing")}</span>;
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

export function Sidebar({ current, mailboxId, onNavigate }: { current: View; mailboxId?: string | undefined; onNavigate?: () => void }) {
  const { t } = useT();
  const api = useApi();
  const openCompose = useCompose((s) => s.open);
  const counts = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const mailboxes = useQuery({ queryKey: ["mailboxes"], queryFn: () => api.mailboxes() });
  const countOf = (v: View) => counts.data?.find((c) => c.view === v);

  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-paper px-3.5 py-5 text-ink">
      <div className="px-2.5 pt-1">
        <Lockup />
      </div>
      <button
        type="button"
        onClick={() => {
          openCompose({});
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
                  href={`/mail/${v}`}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                  aria-current={v === current && !mailboxId ? "page" : undefined}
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

      <section aria-labelledby="mailboxes-h">
        <h2 id="mailboxes-h" className="mb-2 px-3 text-sm font-semibold text-muted">
          {t("shell.mailboxes")}
        </h2>
        <ul className="flex flex-col">
          {mailboxes.data?.map((m) => (
            <li key={m.id}>
              <Link
                href={`/mail/${current}?mailbox=${m.id}`}
                {...(onNavigate ? { onClick: onNavigate } : {})}
                aria-current={m.id === mailboxId ? "page" : undefined}
                title={m.displayName ?? undefined}
                className="flex items-center gap-3 rounded-control px-3 py-1.5 text-sm hover:bg-hover aria-[current=page]:bg-selected aria-[current=page]:font-bold"
              >
                <span aria-hidden className="size-2.5 shrink-0 bg-ink dark:bg-muted" />
                <span className="truncate">{m.address}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <div className="mt-auto flex flex-col gap-3 px-3 pt-4 text-sm text-muted">
        {mailboxes.data && <SyncStatus mailboxes={mailboxes.data} />}
        <Preferences />
        <Account />
      </div>
    </div>
  );
}
