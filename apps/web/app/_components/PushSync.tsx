"use client";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../_lib/api-context";
import { refreshPush, setBadge } from "../_lib/push";

/**
 * Mounted in the mail shell (TASK-022-5): keeps this device's push subscription current (a new server key, a device
 * removed elsewhere) without asking anything, and shows the unread Inbox count on the app icon while the app is open.
 */
export function PushSync() {
  const api = useApi();
  const views = useQuery({ queryKey: ["views"], queryFn: () => api.viewCounts() });
  const unread = views.data?.find((v) => v.view === "inbox")?.unreadCount;
  useEffect(() => {
    if (unread !== undefined) setBadge(unread);
  }, [unread]);

  useEffect(() => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted" || !("serviceWorker" in navigator)) return;
    let stopped = false;
    void (async () => {
      try {
        const [settings, targets] = await Promise.all([api.pushSettings(), api.pushTargets()]);
        if (stopped || !settings.publicKey) return;
        await refreshPush(api, settings.publicKey, (id) => targets.some((t) => t.id === id));
      } catch {
        // offline or signed out: the next start tries again
      }
    })();
    return () => {
      stopped = true;
    };
  }, [api]);
  return null;
}
