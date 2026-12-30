"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { useT } from "../_lib/i18n";
import { installState, promptInstall, usePwa } from "../_lib/pwa";
import { Icon } from "./Icon";
import { Preferences } from "./Preferences";
import { Tooltip } from "./Tooltip";

/** `show("ai")` opens the dialog at the section with that anchor (`SettingsSection anchor`), e.g. from the AI controls. */
export const useSettings = create<{ open: boolean; section: string | null; show(section?: string): void; close(): void }>((set) => ({
  open: false,
  section: null,
  show: (section) => set({ open: true, section: section ?? null }),
  close: () => set({ open: false, section: null }),
}));

/** The element id of a settings section with an anchor (stable, so other parts of the app can link to it). */
export const settingsSectionId = (anchor: string) => `settings-${anchor}`;

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink md:min-h-10";

/** One titled part of the settings; the dialog lists them top to bottom. */
export function SettingsSection({ title, anchor, children }: { title: string; anchor?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section id={anchor ? settingsSectionId(anchor) : undefined} aria-labelledby={id} className="flex scroll-mt-20 flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <h3 id={id} tabIndex={-1} className="text-xs font-bold tracking-[0.08em] text-muted uppercase outline-none">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Theme and language (moved here from the sidebar footer, TASK-046): the same controls, the same persistence. */
function AppearanceSection() {
  const { t } = useT();
  return (
    <SettingsSection title={t("settings.appearance")} anchor="appearance">
      <Preferences />
    </SettingsSection>
  );
}

/** Install: the browser's prompt where it offers one, the Share-menu steps on iOS, else a plain note (TASK-022-1). */
function AppSection() {
  const { t } = useT();
  const { standalone, ios, installEvent } = usePwa();
  const [busy, setBusy] = useState(false);
  const state = installState({ standalone, ios, prompt: !!installEvent });
  return (
    <SettingsSection title={t("settings.app")}>
      {state === "installed" && <p>{t("settings.app.installed")}</p>}
      {state === "prompt" && (
        <>
          <p className="text-muted">{t("settings.app.installHint")}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void promptInstall().finally(() => setBusy(false));
            }}
            className={`${button} flex items-center justify-center gap-2 self-start bg-ink px-4 text-inverse hover:opacity-90 disabled:opacity-60`}
          >
            <Icon name="install" size={18} />
            {t("settings.app.install")}
          </button>
        </>
      )}
      {state === "ios" && (
        <div data-testid="settings-ios-steps" className="flex flex-col gap-2">
          <p className="text-muted">{t("settings.app.ios")}</p>
          <ol className="list-decimal pl-6 marker:text-muted">
            <li>{t("settings.app.ios.step1")}</li>
            <li>{t("settings.app.ios.step2")}</li>
            <li>{t("settings.app.ios.step3")}</li>
          </ol>
        </div>
      )}
      {state === "unsupported" && <p className="text-muted">{t("settings.app.unsupported")}</p>}
    </SettingsSection>
  );
}

/**
 * Settings (TASK-022): a native modal `<dialog>`, full screen below 768 px. The dialog itself is the scroller (plain block
 * layout, sticky header): its height is its content up to the max, with no flex or percentage chain to resolve (TASK-027b). Opened from the sidebar's settings button; Escape and
 * the close button close it, and the browser returns focus to the opener.
 */
const USER_SCROLL = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
const KEEP_IN_VIEW_MS = 2000;

export function SettingsDialog({ children }: { children?: ReactNode }) {
  const { t } = useT();
  const { open, section, close } = useSettings();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>("h2")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  // Opened for one section: bring it into view and put focus on its title (after the sections rendered).
  // Sections above it can grow once their data loads; keep the target in place until the person scrolls.
  useEffect(() => {
    if (!open || !section) return;
    const d = ref.current;
    let observer: ResizeObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      observer?.disconnect();
      observer = undefined;
      clearTimeout(timer);
      for (const e of USER_SCROLL) d?.removeEventListener(e, stop);
    };
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(settingsSectionId(section));
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      target.querySelector<HTMLElement>("h3")?.focus();
      if (!d || typeof ResizeObserver === "undefined") return;
      observer = new ResizeObserver(() => target.scrollIntoView({ block: "start" }));
      for (const child of Array.from(d.children)) observer.observe(child);
      for (const e of USER_SCROLL) d.addEventListener(e, stop, { passive: true });
      timer = setTimeout(stop, KEEP_IN_VIEW_MS);
    });
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [open, section]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={() => useSettings.getState().open && close()}
      className="m-auto max-h-[min(760px,calc(100dvh-3rem))] w-[min(520px,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:max-w-none max-md:rounded-none max-md:border-0 dark:backdrop:bg-black/60"
    >
      {open && (
        <>
          <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-surface px-3 py-2 max-md:pt-[calc(env(safe-area-inset-top)+0.5rem)] md:border-0 md:px-6 md:pt-5 md:pb-1">
            <Tooltip label={t("settings.close")} shortcut={["Esc"]}>
              <button
                type="button"
                onClick={() => ref.current?.close()}
                aria-label={t("settings.close")}
                className="grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink md:order-last md:-mr-2 md:ml-auto md:size-10"
              >
                <Icon name="close" size={20} />
              </button>
            </Tooltip>
            <h2 id={titleId} tabIndex={-1} className="min-w-0 font-read text-[22px] leading-tight font-semibold outline-none md:text-2xl">
              {t("settings.title")}
            </h2>
          </header>
          <div className="flex flex-col gap-4 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:px-6">
            <AppearanceSection />
            {children}
            <AppSection />
          </div>
        </>
      )}
    </dialog>
  );
}
