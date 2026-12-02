"use client";
import { useEffect, useState } from "react";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { useUi } from "../_lib/ui-store";
import { Icon } from "./Icon";

/** Whole seconds left until `until` (never below 0). */
function useSecondsLeft(until: number | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [until]);
  return until === undefined ? null : Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * The single toast, bottom left of the content area (never over the sidebar), above the compose button on phones, and above the bottom bar of a full-screen composer (TASK-038).
 * It stays while hovered or focused (WCAG 2.2.1) and "z" runs its undo from anywhere outside a text field. A toast
 * with a deadline (`until`, the undo window of a send) shows a countdown and ends at the deadline.
 */
export function Toaster() {
  const { t } = useT();
  const { toast, dismiss } = useToast();
  const [paused, setPaused] = useState(false);
  const drawerOpen = useUi((s) => s.drawerOpen);
  const left = useSecondsLeft(toast?.until);

  useEffect(() => {
    if (!toast || toast.sticky) return;
    if (toast.until !== undefined) {
      const timer = setTimeout(() => dismiss(toast.id), Math.max(0, toast.until - Date.now()));
      return () => clearTimeout(timer);
    }
    if (paused) return;
    const timer = setTimeout(() => dismiss(toast.id), toast.undo || toast.action ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [toast, paused, dismiss]);

  useEffect(() => {
    if (!toast?.undo) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== "z" || e.ctrlKey || e.metaKey || e.altKey || target?.closest("input:not([type=checkbox]), textarea, [contenteditable]")) return;
      e.preventDefault();
      toast.undo?.();
      dismiss(toast.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toast, dismiss]);

  const card = toast && (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-control bg-ink py-2 pr-2 pl-4 text-inverse shadow-lg md:w-auto md:max-w-[560px] md:flex-nowrap`}
    >
      {/* A failure's longer text takes the full width on a phone, its actions below; a short note stays on one row. */}
      <p className={`flex min-w-0 flex-1 items-start gap-2.5 py-1.5 md:basis-auto ${toast.error ? "basis-full" : ""}`}>
        {toast.error && (
          <span aria-hidden className="mt-0.5 shrink-0">
            <Icon name="alert" size={18} />
          </span>
        )}
        <span>
          {toast.title && <strong className="font-bold">{toast.title} </strong>}
          {toast.message}
          {toast.hint && <span className="sr-only"> {toast.hint}</span>}
        </span>
      </p>
      <div className="ml-auto flex items-center gap-1">
        {toast.undo && (
          <button
            type="button"
            aria-keyshortcuts="z"
            aria-label={toast.undoLabel}
            onClick={() => {
              toast.undo?.();
              dismiss(toast.id);
            }}
            className="min-h-11 rounded-control px-3 font-bold whitespace-nowrap md:min-h-10"
          >
            <span className="underline underline-offset-4">{t("toast.undo")}</span>
            {/* The countdown is visual only: a live region would read it out every second. */}
            {left !== null && (
              <span aria-hidden className="ml-1.5 inline-block font-normal tabular-nums">
                ({t("toast.seconds", { count: left })})
              </span>
            )}
          </button>
        )}
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              toast.action?.run();
              dismiss(toast.id);
            }}
            className="min-h-11 rounded-control px-3 font-bold whitespace-nowrap underline underline-offset-4 md:min-h-10"
          >
            {toast.action.label}
          </button>
        )}
        <button type="button" aria-label={t("toast.close")} onClick={() => dismiss(toast.id)} className="grid size-11 shrink-0 place-items-center md:size-10">
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  );

  // Two live regions, both always present: failures are announced at once (alert), the rest politely (status).
  // While the phone drawer is open the toast goes under it (the drawer is z-30): over it, the toast covered the drawer's
  // lower rows (e.g. "Dodaj nabiralnik") and swallowed their taps.
  const region = `pointer-events-none fixed inset-x-4 bottom-[var(--dt-toast-bottom,calc(6rem_+_env(safe-area-inset-bottom)))] ${drawerOpen ? "max-md:z-20" : ""} z-50 flex justify-center md:inset-x-auto md:bottom-6 md:left-[272px]`;
  return (
    <>
      <div role="status" aria-live="polite" className={region}>
        {toast && !toast.error && card}
      </div>
      <div role="alert" className={region}>
        {toast?.error && card}
      </div>
    </>
  );
}
