import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { serviceWorkerSource } from "./script";

const ORIGIN = "https://dtmail.example";

/** A Response-like object with what the worker reads. */
function res(body: string, init: { status?: number; type?: string; headers?: Record<string, string>; redirected?: boolean } = {}) {
  const headers = new Map(Object.entries(init.headers ?? { "content-type": "text/html; charset=utf-8" }).map(([k, v]) => [k.toLowerCase(), v]));
  const r = {
    body,
    status: init.status ?? 200,
    type: init.type ?? "basic",
    redirected: init.redirected ?? false,
    headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
    clone: () => r,
  };
  return r;
}
type Res = ReturnType<typeof res>;

/**
 * Runs the shipped worker text in a fresh context with fake `caches`, `fetch` and `self`, recording every cache write.
 * `network` answers fetches (a thrown error = offline).
 */
function load(version = "v1", network: (url: string) => Res = (url) => res(`net:${url}`)) {
  const listeners = new Map<string, (e: unknown) => void>();
  const stores = new Map<string, Map<string, Res>>();
  const puts: { cache: string; key: string }[] = [];
  const keyOf = (r: string | { url: string }) => {
    const raw = typeof r === "string" ? r : r.url;
    return raw.startsWith("/") ? raw : new URL(raw).pathname + new URL(raw).search;
  };
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (r: string | { url: string }) => store.get(keyOf(r)),
      put: async (r: string | { url: string }, v: Res) => {
        puts.push({ cache: name, key: keyOf(r) });
        store.set(keyOf(r), v);
      },
      addAll: async (urls: string[]) => {
        for (const u of urls) {
          puts.push({ cache: name, key: u });
          store.set(u, network(ORIGIN + u));
        }
      },
    };
  };
  const state = { skipped: 0, claimed: 0 };
  const ctx = {
    URL,
    Promise,
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => void state.skipped++,
      clients: { claim: async () => void state.claimed++ },
    },
    caches: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    },
    fetch: async (r: { url: string }) => network(r.url),
  };
  runInNewContext(serviceWorkerSource(version), ctx);
  const route = (url: string, method = "GET", mode = "cors") => runInNewContext(`route(new URL(${JSON.stringify(url)}), ${JSON.stringify(method)}, ${JSON.stringify(mode)})`, ctx) as string;
  /** Dispatches a fetch event; resolves to the answer, or `undefined` when the worker left it to the browser. */
  const fetchEvent = async (path: string, init: { method?: string; mode?: string } = {}) => {
    let answer: Promise<Res> | undefined;
    const url = path.startsWith("http") ? path : ORIGIN + path;
    listeners.get("fetch")!({ request: { url, method: init.method ?? "GET", mode: init.mode ?? "cors" }, respondWith: (p: Promise<Res>) => (answer = p) });
    return answer ? await answer : undefined;
  };
  const lifecycle = async (type: "install" | "activate") => {
    let wait: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  };
  return { route, fetchEvent, lifecycle, listeners, stores, puts, state };
}

describe("service worker routing (TASK-022-1)", () => {
  it("leaves every api request, of any method or mode, to the browser and never caches it", async () => {
    const sw = load();
    for (const path of ["/api/v1/threads?view=inbox", "/api/v1/messages/abc/body", "/api/v1/sync/events", "/api/v1/me", "/api"]) {
      for (const mode of ["cors", "navigate", "same-origin"]) {
        expect(sw.route(ORIGIN + path, "GET", mode)).toBe("none");
        expect(await sw.fetchEvent(path, { mode })).toBeUndefined();
      }
    }
    expect(await sw.fetchEvent("/api/v1/threads/actions", { method: "POST" })).toBeUndefined();
    expect(sw.puts).toEqual([]);
  });

  it("routes by origin, method and path", () => {
    const sw = load();
    expect(sw.route(`${ORIGIN}/_next/static/chunks/app-1a2b.js`)).toBe("static");
    expect(sw.route(`${ORIGIN}/_next/static/media/literata.woff2`)).toBe("static");
    expect(sw.route(`${ORIGIN}/icon-192.png`)).toBe("static");
    expect(sw.route(`${ORIGIN}/manifest.webmanifest`)).toBe("static");
    expect(sw.route(`${ORIGIN}/mail/inbox?thread=t1`, "GET", "navigate")).toBe("page");
    expect(sw.route(`${ORIGIN}/mail/inbox`, "GET", "cors")).toBe("none");
    expect(sw.route(`${ORIGIN}/mail/inbox?_rsc=abc`, "GET", "cors")).toBe("none");
    expect(sw.route(`${ORIGIN}/mail/inbox?_rsc=abc`, "GET", "navigate")).toBe("none");
    expect(sw.route(`${ORIGIN}/_next/image?url=x`)).toBe("none");
    expect(sw.route(`${ORIGIN}/sw.js`)).toBe("none");
    expect(sw.route(`${ORIGIN}/icon-192.png`, "POST")).toBe("none");
    expect(sw.route(`${ORIGIN}/mail/inbox`, "HEAD", "navigate")).toBe("none");
    // Another origin (an image in a mail, a font CDN): never touched.
    expect(sw.route("https://images.example/logo.png")).toBe("none");
    expect(sw.route("https://other.example/mail/inbox", "GET", "navigate")).toBe("none");
  });

  it("serves static files cache first and keeps only complete same-origin answers", async () => {
    let calls = 0;
    const sw = load("v1", (url) => {
      calls++;
      return url.endsWith("/missing.png") ? res("", { status: 404 }) : res(`net:${url}`, { headers: { "content-type": "image/png" } });
    });
    const first = await sw.fetchEvent("/_next/static/chunks/a.js");
    const second = await sw.fetchEvent("/_next/static/chunks/a.js");
    expect(first?.body).toBe(`net:${ORIGIN}/_next/static/chunks/a.js`);
    expect(second).toBe(first);
    expect(calls).toBe(1);
    await sw.fetchEvent("/missing.png");
    expect(sw.puts).toEqual([{ cache: "dt-static-v1", key: "/_next/static/chunks/a.js" }]);
  });

  it("keeps pages by path from the network and falls back to them, then to /offline, when offline", async () => {
    let online = true;
    const sw = load("v1", (url) => {
      if (!online) throw new TypeError("Failed to fetch");
      if (url.endsWith("/private")) return res("p", { headers: { "content-type": "text/html", "cache-control": "private, no-store" } });
      return res(`net:${url}`);
    });
    await sw.lifecycle("install");
    const page = await sw.fetchEvent("/mail/inbox?thread=t1", { mode: "navigate" });
    expect(page?.body).toBe(`net:${ORIGIN}/mail/inbox?thread=t1`);
    await sw.fetchEvent("/private", { mode: "navigate" });
    expect(sw.puts.filter((p) => p.cache === "dt-shell-v1").map((p) => p.key)).toEqual(["/offline", "/manifest.webmanifest", "/icon-192.png", "/icon.svg", "/mail/inbox"]);

    online = false;
    expect((await sw.fetchEvent("/mail/inbox?thread=t2", { mode: "navigate" }))?.body).toBe(`net:${ORIGIN}/mail/inbox?thread=t1`);
    expect((await sw.fetchEvent("/mail/sent", { mode: "navigate" }))?.body).toBe(`net:${ORIGIN}/offline`);
  });

  it("deletes the older dt-* caches on activate, keeps other caches, and claims the pages", async () => {
    const old = load("v1");
    await old.lifecycle("install");
    await old.fetchEvent("/_next/static/a.js");
    const sw = load("v2");
    // The new worker sees the same Cache Storage.
    for (const [name, store] of old.stores) sw.stores.set(name, store);
    sw.stores.set("someone-else", new Map());
    await sw.lifecycle("install");
    await sw.lifecycle("activate");
    expect([...sw.stores.keys()].sort()).toEqual(["dt-shell-v2", "someone-else"]);
    expect(sw.state.claimed).toBe(1);
  });

  it("takes over only when the page asks", () => {
    const sw = load();
    sw.listeners.get("message")!({ data: { type: "hello" } });
    expect(sw.state.skipped).toBe(0);
    sw.listeners.get("message")!({ data: { type: "skip-waiting" } });
    expect(sw.state.skipped).toBe(1);
  });

  it("puts the version into the cache names", () => {
    expect(serviceWorkerSource("abc123")).toContain('const VERSION = "abc123";');
    expect(serviceWorkerSource('x"; evil()')).toContain('const VERSION = "x\\"; evil()";');
  });
});

/** The worker with stand-ins for notifications, windows and the badge; records what it does. */
function loadPush(windows: { url: string }[] = []) {
  const listeners = new Map<string, (e: unknown) => void>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const badges: (number | "clear")[] = [];
  const actions: string[] = [];
  const ctx = {
    URL,
    Promise,
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
      navigator: { setAppBadge: async (n: number) => void badges.push(n), clearAppBadge: async () => void badges.push("clear") },
      clients: {
        matchAll: async () =>
          windows.map((w) => ({ ...w, postMessage: (m: { url: string }) => actions.push(`message ${m.url}`), focus: async () => void actions.push(`focus ${w.url}`) })),
        openWindow: async (url: string) => void actions.push(`open ${url}`),
      },
    },
    caches: {},
  };
  runInNewContext(serviceWorkerSource("v1"), ctx);
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    let wait: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  };
  const push = (data: unknown) => dispatch("push", { data: { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });
  const click = (url: unknown) => dispatch("notificationclick", { notification: { data: { url }, close: () => actions.push("close") } });
  return { push, click, shown, badges, actions };
}

describe("service worker push (TASK-022-5)", () => {
  it("shows the server's title and text, tags it, and sets the badge", async () => {
    const sw = loadPush();
    await sw.push({ v: 1, kind: "mail", title: "Bor Kos", body: "Ponudba", tag: "thread-t1", url: "/mail/inbox?mailbox=m1&thread=t1", badge: 4 });
    expect(sw.shown).toEqual([{ title: "Bor Kos", options: { body: "Ponudba", tag: "thread-t1", renotify: true, icon: "/icon-192.png", data: { url: "/mail/inbox?mailbox=m1&thread=t1" } } }]);
    expect(sw.badges).toEqual([4]);
    await sw.push({ title: "DT Mail", body: "x", badge: 0 });
    expect(sw.badges).toEqual([4, "clear"]);
  });

  it("still shows a notification for an unreadable or empty payload (browsers require one), and never another origin's url", async () => {
    const sw = loadPush();
    await sw.push("{not json");
    await sw.push({ title: 42, url: "https://evil.example/x" });
    await sw.push({ title: "T", url: "//evil.example/x" });
    expect(sw.shown.map((s) => [s.title, (s.options.data as { url: string }).url])).toEqual([
      ["DT Mail", "/mail/inbox"],
      ["DT Mail", "/mail/inbox"],
      ["T", "/mail/inbox"],
    ]);
    expect(sw.badges).toEqual([]);
  });

  it("a click focuses an open DT Mail window and moves it to the thread, else opens one", async () => {
    const open = loadPush([{ url: "https://other.example/" }, { url: `${ORIGIN}/mail/sent` }]);
    await open.click("/mail/inbox?thread=t9");
    expect(open.actions).toEqual(["close", "message /mail/inbox?thread=t9", `focus ${ORIGIN}/mail/sent`]);
    const none = loadPush([]);
    await none.click("https://evil.example/");
    expect(none.actions).toEqual(["close", "open /mail/inbox"]);
  });
});
