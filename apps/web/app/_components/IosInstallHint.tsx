"use client";
import { useEffect, useRef, useState } from "react";
import { useT } from "../_lib/i18n";
import { IOS_HINT_KEY, shouldShowIosHint, usePwa } from "../_lib/pwa";
import { useUi } from "../_lib/ui-store";
import { useSettings } from "./SettingsDialog";

function dismissed(): boolean {
  try {
    return window.localStorage.getItem(IOS_HINT_KEY) !== null;
  } catch {
    return true; // storage blocked: never nag on every load
  }
}

/**
 * One-time hint on iOS outside the Home Screen app (TASK-022-1): Web Push works only in an app added to the Home Screen
 * (iOS 16.4+). Shown once, at the bottom of the mail shell, until "V redu"; Settings keeps the same steps.
 */
export function IosInstallHint() {
  const { t } = useT();
  const { ios, standalone } = usePwa();
  const [show, setShow] = useState(false);
  // Out of the way while the menu or Settings is open (Settings shows the same steps).
  const drawerOpen = useUi((s) => s.drawerOpen);
  const settingsOpen = useSettings((s) => s.open);
  const covered = drawerOpen || settingsOpen;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => setShow(shouldShowIosHint({ ios, standalone, dismissed: dismissed() })), [ios, standalone]);
  // The list keeps its last rows reachable above the card: it pads by the card's height (`--dt-hint-space`).
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!el || !show || covered) return;
    const set = () => root.style.setProperty("--dt-hint-space", `${Math.ceil(el.getBoundingClientRect().height) + 12}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--dt-hint-space");
    };
  }, [show, covered]);
  if (!show || covered) return null;
  const close = () => {
    try {
      window.localStorage.setItem(IOS_HINT_KEY, new Date().toISOString());
    } catch {
      // nothing to keep; it closes for this visit
    }
    setShow(false);
  };
  return (
    <aside
      ref={ref}
      aria-label={t("pwa.iosHint.title")}
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-[480px] items-start gap-3 rounded-control border border-field bg-surface p-4 text-ink shadow-[0_12px_32px_rgb(30_28_23/0.22)] dark:shadow-[0_12px_32px_rgb(0_0_0/0.6)]"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t("pwa.iosHint.title")}</p>
        <p className="mt-1 text-muted">{t("pwa.iosHint.body")}</p>
      </div>
      <button type="button" onClick={close} className="min-h-11 shrink-0 rounded-control border border-line px-4 font-semibold hover:bg-hover">
        {t("pwa.iosHint.dismiss")}
      </button>
    </aside>
  );
}
