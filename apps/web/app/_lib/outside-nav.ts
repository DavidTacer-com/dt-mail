"use client";
import { useCompose } from "./compose-store";
import { useUi } from "./ui-store";
import { useConfirm } from "../_components/ConfirmDialog";
import { useMailboxDialog } from "../_components/MailboxDialog";
import { useSettings } from "../_components/SettingsDialog";

/** Fired on `window` so a component with local state (a menu, a sheet) can close itself too. */
export const DISMISS_OVERLAYS_EVENT = "dt:dismiss-overlays";

/**
 * Clears the way to the page behind (TASK-022b): every modal, the phone drawer and the menus close. A composer is
 * never discarded: it is minimised and keeps its text (and its place in the dock).
 */
export function dismissOverlays(): void {
  useSettings.getState().close();
  useMailboxDialog.getState().show(null);
  useConfirm.getState().close();
  useUi.getState().setDrawerOpen(false);
  const compose = useCompose.getState();
  for (const w of compose.windows) if (!w.minimized) compose.setMinimized(w.key, true);
  // Any other native modal (a future dialog) closes too; its own `close` handler resets its state.
  for (const d of document.querySelectorAll("dialog[open]")) (d as HTMLDialogElement).close();
  window.dispatchEvent(new Event(DISMISS_OVERLAYS_EVENT));
}

/** An internal path the app may move to when something outside it asks (a notification click, a deep link). */
export function isAppPath(url: unknown): url is string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\");
}

/**
 * The one way the app is opened on a page "from outside" (notification click, later other deep links): overlays
 * give way first, then the router shows the page (a thread opens full screen on a phone).
 */
export function openFromOutside(url: unknown, navigate: (path: string) => void): void {
  if (!isAppPath(url)) return;
  dismissOverlays();
  navigate(url);
}
