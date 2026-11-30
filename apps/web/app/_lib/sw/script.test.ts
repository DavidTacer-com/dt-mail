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
