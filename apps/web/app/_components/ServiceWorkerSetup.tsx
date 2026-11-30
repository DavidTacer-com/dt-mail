"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useT } from "../_lib/i18n";
import { applyUpdate, isIos, isStandalone, reloadOnControllerChange, usePwa, type InstallPromptEvent } from "../_lib/pwa";
import { useToast } from "../_lib/toast";

/** How often an open app asks the server for a new worker (also on every return to the app, at most this often). */
const UPDATE_CHECK_MS = 30 * 60_000;

/**
 * Mounted once (Providers): registers `/sw.js` in production builds, offers "Nova različica – osveži" when a new
 * worker waits, and keeps the install prompt and the display mode in the PWA store (TASK-022-1).
 */
export function ServiceWorkerSetup() {
  const { t } = useT();
  const router = useRouter();
  const label = useRef({ message: "", reload: "" });
  label.current = { message: t("pwa.update"), reload: t("pwa.update.reload") };

  useEffect(() => {
    const set = usePwa.getState().set;
    set({ standalone: isStandalone(window), ios: isIos(navigator.userAgent, navigator.maxTouchPoints) });
    const onPrompt = (e: Event) => {
      e.preventDefault(); // the app offers it in Settings instead of the browser's own banner
      set({ installEvent: e as InstallPromptEvent });
    };
    const onInstalled = () => set({ installEvent: null, standalone: true });
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  useEffect(() => {
    // `next dev` serves changing chunks under fixed names: no worker there.
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    let stopped = false;
    let lastCheck = Date.now();
    let registration: ServiceWorkerRegistration | undefined;
    const offer = (worker: ServiceWorker) => {
      if (stopped || usePwa.getState().waiting === worker) return;
      usePwa.getState().set({ waiting: worker });
      useToast.getState().show({ message: label.current.message, sticky: true, action: { label: label.current.reload, run: applyUpdate } });
    };
    const watch = (reg: ServiceWorkerRegistration) => {
      // A worker that waits with a controller in place is an update (without one it is the first install).
      if (reg.waiting && sw.controller) offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const next = reg.installing;
        next?.addEventListener("statechange", () => {
          if (next.state === "installed" && sw.controller) offer(next);
        });
      });
    };
    // A click on a notification (TASK-022-5): the worker asks this window to open the thread.
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type === "open" && typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//")) router.push(data.url);
    };
    sw.addEventListener("message", onMessage);
    const onControllerChange = () => {
      if (reloadOnControllerChange) window.location.reload();
    };
    const check = () => {
      if (document.visibilityState !== "visible" || !registration || Date.now() - lastCheck < UPDATE_CHECK_MS) return;
      lastCheck = Date.now();
      registration.update().catch(() => undefined);
    };
    sw.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", check);
    const timer = setInterval(check, UPDATE_CHECK_MS);
    sw.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        registration = reg;
        if (!stopped) watch(reg);
      })
      .catch(() => undefined); // blocked (private mode, a policy): the app works without it
    return () => {
      stopped = true;
      clearInterval(timer);
      sw.removeEventListener("controllerchange", onControllerChange);
      sw.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", check);
    };
  }, [router]);

  return null;
}
