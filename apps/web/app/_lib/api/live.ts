import { createApiClient, isApiError } from "@dt-mail/api-client";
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
  };
  return api;
}
