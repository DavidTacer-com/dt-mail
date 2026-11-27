import type { Page, Route } from "@playwright/test";
import { DraftStore, fixtureBody, fixtureIdentities, fixtureMailboxes, fixtureMe, fixtureViews, PIXEL_PNG_BASE64, ThreadStore } from "../app/_lib/api/fixtures";
import type { DraftInput } from "../app/_lib/api/types";
import { MOVES, type ThreadAction } from "../app/_lib/api/threads";

export interface MockOptions {
  /** Start signed in (default true). */
  signedIn?: boolean;
  /** Every data call answers 500. */
  fail?: boolean;
  tenantTokens?: Record<string, string>;
  /** The only password sign-in accepts (default "pravilno-geslo"). */
  password?: string;
  /** Sign-in answers this error instead (or the connection fails). */
  signInError?: { status: number; code: string } | "network";
  /** Sign-out answers 500. */
  signOutFails?: boolean;
  /** Thread actions answer 500 (to test rollback). */
  actionsFail?: boolean;
  /** Moves answer 400 `not_supported`, as the api does before TASK-013-2. */
  movesNotSupported?: boolean;
  /** Every thread list answers empty. */
  noThreads?: boolean;
  /** Pages after the first answer 503. */
  failNextPages?: boolean;
  /** Replace the body of every HTML message (security tests: what if the sanitiser let this through?). */
  htmlOverride?: string;
  /** Draft saves (POST/PUT) answer this status (e.g. 500, 400) while true; flip `state.draftsFail` to recover. */
  draftsFail?: number;
  /** Uploads answer 500. */
  uploadsFail?: boolean;
  /** The next draft write is applied but its response is lost (502), as behind a failing proxy. */
  loseNextDraftResponse?: boolean;
}

export interface MockState {
  signedIn: boolean;
  /** CSRF header seen on each sign-out. */
  signOutCsrf: (string | null)[];
  /** Number of GET /me requests. */
  meCalls: number;
  /** Address of the signed-in user (sign-in switches it, to catch data from a previous user). */
  email: string;
  threads: ThreadStore;
  /** Query strings of GET /threads, in order. */
  listQueries: URLSearchParams[];
  /** Paths of GET /img/<token> (proxied images actually loaded). */
  imageLoads: string[];
  /** Bodies of POST /threads/actions, with their CSRF header. */
  actions: { threadIds: string[]; action: ThreadAction | "restore"; undoToken?: string; csrf: string | null }[];
  drafts: DraftStore;
  /** Every draft write: method, id (PUT/DELETE), body, CSRF header. */
  draftWrites: { method: string; id: string | null; body: (DraftInput & { version?: number }) | null; csrf: string | null; key: string | null }[];
  /** Multipart uploads: filename, size, CSRF header. */
  uploads: { filename: string; size: number; csrf: string | null }[];
  draftsFail: number | null;
  loseNextDraftResponse: boolean;
}

const error = (route: Route, status: number, code: string) =>
  route.fulfill({ status, json: { error: { code, message: code, requestId: "00000000-0000-4000-8000-000000000000" } } });

/** Answers /api/v1 in the browser with the shared fixtures, so e2e runs the real (live) client without a backend. */
export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockState> {
  const state: MockState = {
    signedIn: options.signedIn ?? true, signOutCsrf: [], meCalls: 0, email: fixtureMe.user.email ?? "",
    threads: new ThreadStore(Date.now()), listQueries: [], actions: [], imageLoads: [],
    drafts: new DraftStore(Date.now, fixtureMe.mailboxes[0]!.id), draftWrites: [], uploads: [], draftsFail: options.draftsFail ?? null,
    loseNextDraftResponse: options.loseNextDraftResponse ?? false,
  };
  // Idempotency as the api (api.md §Idempotency): the same key replays the stored response.
  const replies = new Map<string, { status: number; json?: unknown }>();
  const password = options.password ?? "pravilno-geslo";
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/v1/auth/sign-in" && req.method() === "POST") {
      const body = req.postDataJSON() as { email: string; password: string };
      if (options.signInError === "network") return route.abort("connectionrefused");
      if (options.signInError) return error(route, options.signInError.status, options.signInError.code);
      if (body.password !== password) return error(route, 401, "unauthenticated");
      state.signedIn = true;
      state.email = body.email;
      return route.fulfill({ json: { userId: fixtureMe.userId, mailboxId: fixtureMe.mailboxes[0]!.id, created: false, csrfToken: fixtureMe.csrfToken } });
    }
    if (path === "/api/v1/me") state.meCalls++;
    if (!state.signedIn) return error(route, 401, "unauthenticated");
    if (path === "/api/v1/auth/sign-out" && req.method() === "POST") {
      state.signOutCsrf.push(req.headers()["x-csrf-token"] ?? null);
      if (options.signOutFails) return error(route, 500, "internal");
      state.signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (options.fail) return error(route, 500, "internal");
    if (path === "/api/v1/me") {
      const theme = { logoUrl: null, tokens: options.tenantTokens ?? {} };
      const user = { ...fixtureMe.user, email: state.email };
      return route.fulfill({ json: { ...fixtureMe, user, tenant: { ...fixtureMe.tenant, theme } } });
    }
    if (path === "/api/v1/mailboxes") return route.fulfill({ json: { items: fixtureMailboxes(Date.now()) } });
    if (path === "/api/v1/views") {
      // Unread counts follow the store, as the real server's do; totals stay as in the fixtures.
      const items = fixtureViews.map((v) => ({ ...v, unreadCount: v.view === "drafts" ? 0 : state.threads.list({ view: v.view, unread: true, limit: 1000 }).items.length }));
      return route.fulfill({ json: { items } });
    }
    if (path === "/api/v1/threads" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      state.listQueries.push(q);
      if (options.noThreads) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (options.failNextPages && q.get("cursor")) return error(route, 503, "unavailable");
      const page = state.threads.list({
        view: q.get("view") as never,
        mailboxId: q.get("mailboxId") ?? undefined,
        unread: q.get("unread") === "true",
        cursor: q.get("cursor"),
        limit: Number(q.get("limit") ?? 50),
      });
      return route.fulfill({ json: page });
    }
    if (path.startsWith("/api/v1/attachments/") && path.endsWith("/content") && new URL(req.url()).searchParams.get("disposition") === "inline") {
      state.imageLoads.push(path);
      return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(PIXEL_PNG_BASE64, "base64") });
    }
    if (path.startsWith("/api/v1/attachments/") && path.endsWith("/content")) {
      return route.fulfill({ status: 200, contentType: "application/octet-stream", headers: { "content-disposition": 'attachment; filename="Ponudba_v2.pdf"' }, body: "%PDF-1.4 synthetic" });
    }
    if (path.startsWith("/api/v1/img/")) {
      state.imageLoads.push(path);
      return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(PIXEL_PNG_BASE64, "base64") });
    }
    const threadMatch = path.match(/^\/api\/v1\/threads\/([0-9a-f-]{36})$/);
    if (threadMatch && req.method() === "GET") {
      const detail = state.threads.detail(threadMatch[1]!);
      return detail ? route.fulfill({ json: detail }) : error(route, 404, "not_found");
    }
    const bodyMatch = path.match(/^\/api\/v1\/messages\/([0-9a-f-]{36})\/body$/);
    if (bodyMatch) {
      const meta = state.threads.message(bodyMatch[1]!);
      if (!meta) return error(route, 404, "not_found");
      const images = new URL(req.url()).searchParams.get("images") === "shown" ? "shown" : "blocked";
      const body = fixtureBody(meta, images, new URL(req.url()).origin);
      if (options.htmlOverride && body.html) body.html = options.htmlOverride;
      return route.fulfill({ json: body });
    }
    if (path === "/api/v1/threads/actions" && req.method() === "POST") {
      const body = req.postDataJSON() as { threadIds: string[]; action: ThreadAction | "restore"; undoToken?: string };
      state.actions.push({ ...body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.actionsFail) return error(route, 500, "internal");
      if (body.action === "restore") {
        const items = state.threads.restore(body.undoToken ?? "");
        return items === "not_found" ? error(route, 404, "not_found") : route.fulfill({ json: { items, undo: null } });
      }
      if (options.movesNotSupported && MOVES[body.action])
        return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "action", issue: "not_supported" }] } } });
      try {
        return route.fulfill({ json: state.threads.perform(body.threadIds, body.action) });
      } catch {
        return error(route, 404, "not_found");
      }
    }
    if (path === "/api/v1/identities") return route.fulfill({ json: { items: fixtureIdentities(Date.now()) } });
    const draftMatch = path.match(/^\/api\/v1\/drafts(?:\/([0-9a-f-]{36}))?$/);
    if (draftMatch) {
      const id = draftMatch[1] ?? null;
      const method = req.method();
      if (method === "GET" && id) {
        const d = state.drafts.get(id);
        return d === "not_found" ? error(route, 404, "not_found") : route.fulfill({ json: d });
      }
      const body = method === "DELETE" ? null : (req.postDataJSON() as DraftInput & { version?: number });
      const key = req.headers()["idempotency-key"] ?? null;
      state.draftWrites.push({ method, id, body, csrf: req.headers()["x-csrf-token"] ?? null, key });
      if (method === "DELETE" && id) return state.drafts.remove(id) ? route.fulfill({ status: 204 }) : error(route, 404, "not_found");
      if (state.draftsFail) return error(route, state.draftsFail, state.draftsFail === 400 ? "validation_failed" : "internal");
      const seen = key ? replies.get(key) : undefined;
      if (seen) return seen.json ? route.fulfill({ status: seen.status, json: seen.json }) : error(route, seen.status, seen.status === 409 ? "conflict" : "not_found");
      let reply: { status: number; json?: unknown } = { status: 404 };
      if (method === "POST" && !id) reply = { status: 201, json: state.drafts.create(body!) };
      if (method === "PUT" && id) {
        const r = state.drafts.update(id, body as DraftInput & { version: number });
        reply = r === "not_found" ? { status: 404 } : r === "conflict" ? { status: 409 } : { status: 200, json: r };
      }
      if (key) replies.set(key, reply);
      if (state.loseNextDraftResponse) {
        state.loseNextDraftResponse = false;
        return error(route, 502, "unavailable");
      }
      return reply.json ? route.fulfill({ status: reply.status, json: reply.json }) : error(route, reply.status, reply.status === 409 ? "conflict" : "not_found");
    }
    if (path === "/api/v1/uploads" && req.method() === "POST") {
      const raw = req.postDataBuffer() ?? Buffer.alloc(0);
      const name = /filename="([^"]*)"/.exec(raw.toString("latin1"))?.[1] ?? "file";
      const filename = Buffer.from(name, "latin1").toString("utf8");
      const start = raw.indexOf("\r\n\r\n") + 4;
      const end = raw.lastIndexOf("\r\n--");
      const size = Math.max(0, end - start);
      state.uploads.push({ filename, size, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.uploadsFail) return error(route, 500, "internal");
      return route.fulfill({ status: 201, json: state.drafts.upload(filename, "application/pdf", size) });
    }
    return error(route, 404, "not_found");
  });
  return state;
}
