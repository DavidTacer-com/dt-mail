import { createApiClient, isApiError } from "@dt-mail/api-client";
import type { ThreadSummary } from "./threads";
import { ApiError, type MailApi } from "./types";

/**
 * MailApi over the generated client. Same origin as the web app (Caddy routes /api/* in prod; `next dev` rewrites
 * when DT_API_ORIGIN is set). The session is the `__Host-dt_session` cookie; mutating calls send the CSRF token
 * from sign-in or /me (docs/technical/api.md §Auth).
 */
export function createLiveApi(origin: string, fetchImpl: (req: Request) => Promise<Response> = (req) => fetch(req)): MailApi {
  const client = createApiClient({ baseUrl: origin, fetch: (req) => fetchImpl(req) });
  let csrfToken: string | null = null;

  async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
    const { data, error, response } = await call;
    if (response.ok) return data as T;
    throw new ApiError(response.status, isApiError(error) ? error.error.code : "internal");
  }
  const csrf = () => ({ headers: csrfToken ? { "X-CSRF-Token": csrfToken } : {} });

  /** Endpoints not yet in the generated client (TASK-031): same conventions, plain fetch. */
  async function raw<T>(method: "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    {
      if (!csrfToken) await api.me(); // the token is only known after /me (e.g. after a reload)
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
      headers["Idempotency-Key"] = crypto.randomUUID(); // a retried request is replayed, not applied twice
    }
    const init: RequestInit = { method, headers, credentials: "same-origin" };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await fetchImpl(new Request(`${origin}${path}`, init));
    const json: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined);
    if (!response.ok) throw new ApiError(response.status, isApiError(json) ? json.error.code : "internal");
    if (json === undefined || json === null || typeof json !== "object") throw new ApiError(response.status, "internal");
    return json as T;
  }

  const api: MailApi = {
    async me() {
      const me = await unwrap(client.GET("/api/v1/me"));
      csrfToken = me.csrfToken;
      return me;
    },
    async mailboxes() {
      return (await unwrap(client.GET("/api/v1/mailboxes"))).items;
    },
    async viewCounts() {
      return (await unwrap(client.GET("/api/v1/views"))).items;
    },
    async signIn(email, password) {
      const result = await unwrap(client.POST("/api/v1/auth/sign-in", { body: { email, password } }));
      csrfToken = result.csrfToken;
      return result;
    },
    async signOut() {
      if (!csrfToken) {
        // After a reload the token is only known once /me answered; a 401 there means already signed out.
        try {
          await api.me();
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) return;
          throw error;
        }
      }
      try {
        await unwrap(client.POST("/api/v1/auth/sign-out", csrf()));
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      }
      csrfToken = null;
    },
    async threads({ view, mailboxId, unread, cursor, limit = 50 }) {
      const query: { view: typeof view; limit: number; mailboxId?: string; unread?: boolean; cursor?: string } = { view, limit };
      if (mailboxId) query.mailboxId = mailboxId;
      if (unread) query.unread = true;
      if (cursor) query.cursor = cursor;
      return unwrap(client.GET("/api/v1/threads", { params: { query } }));
    },
    async thread(id) {
      return unwrap(client.GET("/api/v1/threads/{id}", { params: { path: { id } } }));
    },
    async messageBody(id, images) {
      return unwrap(client.GET("/api/v1/messages/{id}/body", { params: { path: { id }, query: { images } } }));
    },
    async threadAction(threadIds, action) {
      return (await raw<{ items: ThreadSummary[] }>("POST", "/api/v1/threads/actions", { threadIds, action })).items;
    },
  };
  return api;
}
