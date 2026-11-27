"use client";
import { useEffect, useState } from "react";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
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
 * The single toast, bottom left of the content area (never over the sidebar), above the compose button on phones.
 * It stays while hovered or focused (WCAG 2.2.1) and "z" runs its undo from anywhere outside a text field. A toast
 * with a deadline (`until`, the undo window of a send) shows a countdown and ends at the deadline.
 */
export function Toaster() {
  const { t } = useT();
  const { toast, dismiss } = useToast();
  const [paused, setPaused] = useState(false);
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

  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-24 z-40 flex justify-center md:inset-x-auto md:bottom-6 md:left-[272px]">
      {toast && (
        <div
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
          className="pointer-events-auto flex min-h-12 items-center gap-4 rounded-control bg-ink py-2 pr-2 pl-4 text-inverse shadow-lg"
        >
          <span className={toast.error ? "font-semibold" : undefined}>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              aria-keyshortcuts="z"
              aria-label={toast.undoLabel}
              onClick={() => {
                toast.undo?.();
                dismiss(toast.id);
              }}
              className="min-h-10 rounded-control px-3 font-bold whitespace-nowrap underline underline-offset-4"
            >
              {t("toast.undo")}
              {/* The countdown is visual only: a live region would read it out every second. */}
              {left !== null && (
                <span aria-hidden className="ml-1.5 inline-block min-w-[2ch] font-normal tabular-nums no-underline">
                  {left}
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
              className="min-h-10 rounded-control px-3 font-bold whitespace-nowrap underline underline-offset-4"
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" aria-label={t("toast.close")} onClick={() => dismiss(toast.id)} className="grid size-10 shrink-0 place-items-center">
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
