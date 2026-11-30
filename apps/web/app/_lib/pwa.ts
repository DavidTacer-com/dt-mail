"use client";
import { create } from "zustand";

/**
 * Installable app (TASK-022-1, ADR-057): service worker registration with an update offer, the install prompt of
 * Chromium browsers and the iOS "Add to Home Screen" hint. Pure parts are exported for unit tests.
 */

/** Chromium's `beforeinstallprompt` event (not in the DOM typings). */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Running as an installed app (Home Screen on iOS, an app window elsewhere). */
export function isStandalone(win: Pick<Window, "matchMedia"> & { navigator: object }): boolean {
  return (win.navigator as { standalone?: boolean }).standalone === true || win.matchMedia("(display-mode: standalone)").matches;
}

/**
 * iPhone, iPod or iPad (an iPad reports itself as a Mac but has touch). Every browser there installs through the
 * Share menu, and Web Push works only in an app added to the Home Screen (iOS 16.4+).
 */
export function isIos(userAgent: string, maxTouchPoints: number): boolean {
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return true;
  return /\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1;
}

export type InstallState = "installed" | "prompt" | "ios" | "unsupported";

export function installState({ standalone, ios, prompt }: { standalone: boolean; ios: boolean; prompt: boolean }): InstallState {
  if (standalone) return "installed";
  if (prompt) return "prompt";
  if (ios) return "ios";
  return "unsupported";
}

/** localStorage key of the one-time iOS hint; set when it was dismissed. */
export const IOS_HINT_KEY = "dt-ios-install-hint";

export function shouldShowIosHint({ ios, standalone, dismissed }: { ios: boolean; standalone: boolean; dismissed: boolean }): boolean {
  return ios && !standalone && !dismissed;
}

interface PwaState {
  /** The deferred install prompt, while the browser offers one. */
  installEvent: InstallPromptEvent | null;
  /** A new service worker that waits for the page to let it take over. */
  waiting: ServiceWorker | null;
  standalone: boolean;
  ios: boolean;
  set(patch: Partial<Omit<PwaState, "set">>): void;
}

export const usePwa = create<PwaState>((set) => ({
  installEvent: null,
  waiting: null,
  standalone: false,
  ios: false,
  set: (patch) => set(patch),
}));

/** Shows the browser's install dialog; true when the user accepted. The event can be used only once. */
export async function promptInstall(): Promise<boolean> {
  const event = usePwa.getState().installEvent;
  if (!event) return false;
  usePwa.getState().set({ installEvent: null });
  await event.prompt();
  const choice = await event.userChoice;
  return choice.outcome === "accepted";
}

/** Lets the waiting worker take over; the page reloads once it controls the page (see `ServiceWorkerSetup`). */
export function applyUpdate(): void {
  const worker = usePwa.getState().waiting;
  if (!worker) return;
  reloadOnControllerChange = true;
  worker.postMessage({ type: "skip-waiting" });
}

/** Set only after the user asked for the update: the first install also changes the controller, without a reload. */
export let reloadOnControllerChange = false;
