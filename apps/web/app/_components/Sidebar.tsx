"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { locales } from "@dt-mail/i18n";
import { views, type Mailbox, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { relativeTime, useT } from "../_lib/i18n";
import { useUi, type ThemePref } from "../_lib/ui-store";
import { Lockup } from "./BrandMark";
import { Icon } from "./Icon";

/** Views whose number is a total, not an unread count. */
const TOTAL_VIEWS: ReadonlySet<View> = new Set(["drafts"]);

function SyncStatus({ mailboxes }: { mailboxes: Mailbox[] }) {
  const { t, locale } = useT();
  if (mailboxes.some((m) => m.syncState === "error")) return <span className="text-danger">{t("shell.syncError")}</span>;
  if (mailboxes.some((m) => m.syncState === "syncing")) return <span>{t("shell.syncing")}</span>;
  const oldest = mailboxes.map((m) => m.lastSyncedAt).filter((x): x is string => !!x).sort()[0];
  return oldest ? <span>{t("shell.synced", { time: relativeTime(locale, oldest) })}</span> : null;
}

/** ARIA radio group: one tab stop (the checked option), arrow keys move and select. */
function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; content: React.ReactNode }[];
  onChange: (v: T) => void;
}) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = (i + step + options.length) % options.length;
    onChange(options[next]!.value);
    e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="flex rounded-control border border-line p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.label}
          title={o.label}
          tabIndex={value === o.value ? 0 : -1}
          onClick={() => onChange(o.value)}
          className="flex h-8 min-w-8 items-center justify-center rounded-[4px] border border-transparent px-2 text-sm font-semibold text-muted hover:text-ink aria-checked:border-ink aria-checked:bg-surface aria-checked:text-ink"
        >
          {o.content}
        </button>
      ))}
    </div>
  );
}

function Preferences() {
  const { t, locale } = useT();
  const { themePref, setThemePref, setLocale } = useUi();
  const themes: { value: ThemePref; icon: "monitor" | "sun" | "moon" }[] = [
    { value: "system", icon: "monitor" },
    { value: "light", icon: "sun" },
    { value: "dark", icon: "moon" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented
        label={t("shell.theme")}
        value={themePref}
        onChange={setThemePref}
        options={themes.map((o) => ({ value: o.value, label: t(`shell.theme.${o.value}`), content: <Icon name={o.icon} size={18} /> }))}
      />
      <Segmented
        label={t("shell.language")}
        value={locale}
        onChange={setLocale}
        options={locales.map((l) => ({ value: l, label: l === "sl" ? "Slovenščina" : "English", content: l.toUpperCase() }))}
      />
    </div>
  );
}

function Account() {
  const { t } = useT();
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  async function signOut() {
    try {
      await api.signOut();
    } finally {
      // Even if the server call failed, this tab forgets the account and shows the sign-in page.
      queryClient.clear();
      router.replace("/sign-in");
    }
  }
  return (
    <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
      <span className="truncate" title={me.data?.user.name ?? undefined}>
        {me.data?.user.email}
      </span>
      <button type="button" onClick={() => void signOut()} className="shrink-0 font-semibold text-ink underline underline-offset-4">
        {t("shell.signOut")}
      </button>
    </div>
  );
}

export function Sidebar({ current, onNavigate }: { current: View; onNavigate?: () => void }) {
  const { t } = useT();
  const api = useApi();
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

      <section aria-labelledby="mailboxes-h">
        <h2 id="mailboxes-h" className="mb-2 px-3 text-sm font-semibold text-muted">
          {t("shell.mailboxes")}
        </h2>
        <ul className="flex flex-col">
          {mailboxes.data?.map((m) => (
            <li key={m.id} className="flex items-center gap-3 px-3 py-1.5 text-sm" title={m.displayName ?? undefined}>
              <span aria-hidden className="size-2.5 shrink-0 bg-ink dark:bg-muted" />
              <span className="truncate">{m.address}</span>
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
