"use client";
import type { MailApi, PushSubscriptionInput } from "./api";
import { isIos, isStandalone } from "./pwa";

/**
 * Web Push in the browser (TASK-022-5, ADR-058): permission only on the user's click, subscribe with the server's VAPID
 * key, register the subscription with the api, keep it current. Pure parts are exported for unit tests.
 */

/** localStorage: this browser's `push_targets` id, to mark "ta naprava" and to remove it on sign-out. */
export const TARGET_KEY = "dt-push-target";

export type PushSupport = "ok" | "ios-install" | "unsupported";

/** iOS has the Push API only in a Home Screen app (16.4+); elsewhere it needs a service worker, PushManager, Notification. */
export function pushSupport(win: { navigator: Navigator; matchMedia: Window["matchMedia"] } & Partial<Record<"PushManager" | "Notification", unknown>>): PushSupport {
  const ios = isIos(win.navigator.userAgent, win.navigator.maxTouchPoints);
  if (ios && !isStandalone(win)) return "ios-install";
  if (!("serviceWorker" in win.navigator) || !win.PushManager || !win.Notification) return "unsupported";
  return "ok";
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Whether a subscription was made with this server key (a new key makes it useless). */
export function sameKey(subscriptionKey: ArrayBuffer | null | undefined, publicKey: string): boolean {
  if (!subscriptionKey) return false;
  const a = new Uint8Array(subscriptionKey);
  const b = keyBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** The api body from `PushSubscription.toJSON()`; null when the browser left out a part. */
export function subscriptionBody(json: PushSubscriptionJSON): PushSubscriptionInput | null {
  const { endpoint, keys } = json;
  if (!endpoint || !keys?.p256dh || !keys.auth) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

function storedTarget(): string | null {
  try {
    return localStorage.getItem(TARGET_KEY);
  } catch {
    return null;
  }
}
function storeTarget(id: string | null): void {
  try {
    if (id) localStorage.setItem(TARGET_KEY, id);
    else localStorage.removeItem(TARGET_KEY);
  } catch {
    // only the "ta naprava" mark is lost
  }
}
export const thisDeviceTarget = storedTarget;

async function registration(): Promise<ServiceWorkerRegistration> {
  // The worker is registered by ServiceWorkerSetup; wait for it (never in `next dev`).
  return navigator.serviceWorker.ready;
}

/** This browser's current subscription, if any. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Subscribes with `publicKey` (dropping a subscription of another key) and registers it with the api. */
async function subscribe(api: MailApi, publicKey: string): Promise<string> {
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const body = subscriptionBody(sub.toJSON());
  if (!body) throw new Error("incomplete subscription");
  const target = await api.subscribePush(body);
  storeTarget(target.id);
  return target.id;
}

export type EnableResult = "enabled" | "denied" | "dismissed";

/** The click on "Vklopi obvestila": asks for permission (iOS requires this to come from a tap), then subscribes. */
export async function enablePush(api: MailApi, publicKey: string): Promise<EnableResult> {
  const permission = await Notification.requestPermission();
  if (permission === "denied") return "denied";
  if (permission !== "granted") return "dismissed";
  await subscribe(api, publicKey);
  return "enabled";
}

/** Turns notifications off for this browser: the subscription and its row on the server. Best effort on both sides. */
export async function disablePush(api: MailApi): Promise<void> {
  const id = storedTarget();
  storeTarget(null);
  const sub = await currentSubscription().catch(() => null);
  await Promise.allSettled([sub?.unsubscribe(), id ? api.removePushTarget(id) : undefined]);
}

/**
 * On app start, with permission already granted: a subscription made with an older server key, or one the server does
 * not know (removed elsewhere), is replaced and registered again. Nothing is asked of the user here.
 */
export async function refreshPush(api: MailApi, publicKey: string, known: (id: string) => boolean): Promise<"unchanged" | "refreshed" | "off"> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return "off";
  const sub = await currentSubscription();
  if (!sub) return "off";
  const id = storedTarget();
  if (id && !known(id)) {
    // Removed from the device list (here or on another device): it stays off here too.
    await sub.unsubscribe();
    storeTarget(null);
    return "off";
  }
  if (id && sameKey(sub.options.applicationServerKey, publicKey)) return "unchanged";
  const next = await subscribe(api, publicKey);
  // A new server key gives a new endpoint: the old row goes.
  if (id && id !== next) await api.removePushTarget(id).catch(() => undefined);
  return "refreshed";
}

/** The app badge (iOS 16.4+ Home Screen apps, desktop Chromium): unread Inbox messages; cleared at 0. */
export function setBadge(count: number): void {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (!nav.setAppBadge) return;
  (count > 0 ? nav.setAppBadge(count) : (nav.clearAppBadge?.() ?? nav.setAppBadge(0))).catch(() => undefined);
}
