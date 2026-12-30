import { createApiClient, isApiError } from "@dt-mail/api-client";
import { ApiError, type ActionResult, type AiSettings, type AutoReply, type ApiView, type BlockedSender, type CreatedRule, type Rule, type AiTestResult, type AssistantEvent, type DeletedFolder, type Draft, type Folder, type EmptyTrashResult, type Mailbox, type MailApi, type MessageMeta, type NudgeDays, type Outbox, type PushSettings, type PushTarget, type RespondResult, type SendResult, type Signature, type SyncNow, type UnsubscribeResult, type Upload, type ViewActionResult } from "./types";
import { apiQuery } from "./threads";
import { createSseParser } from "../ai-assist";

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
    throw fail(response.status, error);
  }
  const csrf = () => ({ headers: csrfToken ? { "X-CSRF-Token": csrfToken } : {} });

  const fail = (status: number, body: unknown, retryAfter: string | null = null) =>
    new ApiError(status, isApiError(body) ? body.error.code : "internal", isApiError(body) ? (body.error.details ?? []) : [], parseRetryAfter(retryAfter));

  /**
   * Mutations: CSRF token, an Idempotency-Key (a retried request is replayed, not applied twice), and the error format.
   * Plain fetch, so thread actions (not yet in the generated client) and multipart uploads share one path.
   */
  async function send<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, key: string = crypto.randomUUID(), onResponse?: (r: Response) => void): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (!csrfToken) await api.me(); // the token is only known after /me (e.g. after a reload)
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    headers["Idempotency-Key"] = key;
    const init: RequestInit = { method, headers, credentials: "same-origin" };
    if (body instanceof FormData) init.body = body; // the browser sets the multipart boundary
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(new Request(`${origin}${path}`, init));
    onResponse?.(response);
    const json: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined);
    if (!response.ok) throw fail(response.status, json, response.headers.get("retry-after"));
    // 204, or 202 "queued" without a body (`POST /push/test`).
    if (response.status === 204 || (response.status === 202 && json === undefined)) return undefined as T;
    if (json === undefined || json === null || typeof json !== "object") throw new ApiError(response.status, "internal");
    return json as T;
  }

  /**
   * A streamed AI call (TASK-028/029): `delta` text to `onText`, other events (`tool`, `source`, …) to `onEvent`; resolves
   * with the `done` data. No Idempotency-Key: a stream is not replayed; a retry is a new call. Refusals before the stream
   * are JSON errors; `event: error` rejects after what arrived.
   */
  async function stream(path: string, body: unknown, onText: (text: string) => void, onEvent: (event: string, data: Record<string, unknown>) => void, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!csrfToken) await api.me();
    const headers: Record<string, string> = { accept: "text/event-stream", "content-type": "application/json" };
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    const response = await fetchImpl(new Request(`${origin}${path}`, { method: "POST", headers, credentials: "same-origin", body: JSON.stringify(body), ...(signal ? { signal } : {}) }));
    if (!response.ok || !response.body) {
      const json: unknown = await response.json().catch(() => undefined);
      throw fail(response.status, json, response.headers.get("retry-after"));
    }
    let done: Record<string, unknown> | null = null;
    let failure: ApiError | null = null;
    const parse = createSseParser((e) => {
      const data = JSON.parse(e.data) as Record<string, unknown>;
      if (e.event === "delta") {
        if (typeof data.text === "string") onText(data.text);
      } else if (e.event === "done") done = data;
      else if (e.event === "error") failure = fail(502, { error: data });
      else onEvent(e.event, data);
    });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      parse(value);
    }
    if (failure) throw failure;
    if (!done) throw new ApiError(502, "ai_provider_error");
    return done;
  }

  const api: MailApi = {
    async me() {
      const me = await unwrap(client.GET("/api/v1/me"));
      csrfToken = me.csrfToken;
      return me;
    },
    sync: (cursor) => unwrap(client.GET("/api/v1/sync", { params: { query: { cursor } } })),
    liveEvents: () => (typeof EventSource === "undefined" ? null : new EventSource(`${origin}/api/v1/sync/events`)),
    async mailboxes() {
      return (await unwrap(client.GET("/api/v1/mailboxes"))).items;
    },
    async viewCounts() {
      return (await unwrap(client.GET("/api/v1/views"))).items;
    },
    async folders(mailboxId) {
      return (await unwrap(client.GET("/api/v1/folders", { params: { query: { mailboxId } } }))).items;
    },
    addMailbox: (input, key) => send<Mailbox>("POST", "/api/v1/mailboxes", input, key),
    updateMailbox: (id, input) => send<Mailbox>("PATCH", `/api/v1/mailboxes/${encodeURIComponent(id)}`, input),
    removeMailbox: (id) => send<void>("DELETE", `/api/v1/mailboxes/${encodeURIComponent(id)}`),
    syncNow: (mailboxId) => send<SyncNow>("POST", "/api/v1/mailboxes/sync-now", mailboxId ? { mailboxId } : {}),
    makePrimary: (id, password) => send<Mailbox>("POST", `/api/v1/mailboxes/${encodeURIComponent(id)}/primary`, { password }),
    async signature(id) {
      return unwrap(client.GET("/api/v1/mailboxes/{id}/signature", { params: { path: { id } } }));
    },
    setSignature: (id, input) => send<Signature>("PUT", `/api/v1/mailboxes/${encodeURIComponent(id)}/signature`, input),
    // No Idempotency-Key: a preview stores nothing, and a key per keystroke would only fill the replay table.
    async previewSignature(id, html, mode) {
      if (!csrfToken) await api.me();
      return unwrap(client.POST("/api/v1/mailboxes/{id}/signature/preview", { params: { path: { id } }, body: { html, mode }, ...csrf() }));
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
    async threads(page) {
      const { view, mailboxId, domain, unread, folderId, cursor, limit = 50 } = apiQuery(page);
      const query: { view: typeof view; limit: number; mailboxId?: string; domain?: string; unread?: boolean; folderId?: string; cursor?: string } = { view, limit };
      if (view === "folder" && folderId) query.folderId = folderId;
      else if (mailboxId) query.mailboxId = mailboxId;
      else if (domain) query.domain = domain;
      if (unread) query.unread = true;
      if (cursor) query.cursor = cursor;
      return unwrap(client.GET("/api/v1/threads", { params: { query } }));
    },
    async search({ q, mailboxId, domain, view, folderId, cursor, limit = 50, tz }) {
      const query: { q: string; limit: number; mailboxId?: string; domain?: string; view?: ApiView; folderId?: string; unread?: boolean; cursor?: string; tz?: string } = { q, limit };
      // Only in the open view (TASK-080), with the same scope parameters as its list.
      if (view === "unread") {
        query.view = "inbox";
        query.unread = true;
      } else if (view && (view !== "folder" || folderId)) query.view = view;
      if (query.view === "folder" && folderId) query.folderId = folderId;
      else if (mailboxId) query.mailboxId = mailboxId;
      else if (domain) query.domain = domain;
      if (cursor) query.cursor = cursor;
      if (tz) query.tz = tz;
      return unwrap(client.GET("/api/v1/search", { params: { query } }));
    },
    async suggestContacts(q, limit = 8) {
      const body = await unwrap(client.GET("/api/v1/contacts/suggest", { params: { query: { q, limit } } }));
      return body.items;
    },
    async thread(id) {
      return unwrap(client.GET("/api/v1/threads/{id}", { params: { path: { id } } }));
    },
    async messageBody(id, images) {
      return unwrap(client.GET("/api/v1/messages/{id}/body", { params: { path: { id }, query: { images } } }));
    },
    attachmentPreviewUrl: (id) => `${origin}/api/v1/attachments/${encodeURIComponent(id)}/preview`,
    async attachmentPreviewText(id, signal) {
      const response = await fetchImpl(new Request(`${origin}/api/v1/attachments/${encodeURIComponent(id)}/preview`, { credentials: "same-origin", ...(signal ? { signal } : {}) }));
      if (!response.ok) throw fail(response.status, await response.json().catch(() => undefined));
      // Only plain text is shown as text: anything else would be a server that does not keep its contract.
      if (!/^text\/plain\b/i.test(response.headers.get("content-type") ?? "")) throw new ApiError(response.status, "preview_unavailable");
      return { text: await response.text(), truncated: response.headers.get("x-preview-truncated") === "true" };
    },
    async threadAction(threadIds, action, view, messageIds) {
      const r = await send<ActionResult>("POST", "/api/v1/threads/actions", { threadIds, action, ...(view ? { view } : {}), ...(messageIds ? { messageIds } : {}) });
      return { items: r.items, undo: r.undo ?? null };
    },
    async starMessages(messageIds, star) {
      return (await send<{ items: MessageMeta[] }>("POST", "/api/v1/messages/actions", { messageIds, action: star ? "star" : "unstar" })).items;
    },
    async snoozeThreads(threadIds, until) {
      const r = await send<ActionResult>("POST", "/api/v1/threads/actions", until ? { threadIds, action: "snooze", until } : { threadIds, action: "unsnooze" });
      return { items: r.items, undo: r.undo ?? null };
    },
    createFolder: (input) => send<Folder>("POST", "/api/v1/folders", input),
    renameFolder: (id, name) => send<Folder>("PATCH", `/api/v1/folders/${encodeURIComponent(id)}`, { name }),
    deleteFolder: (id) => send<DeletedFolder>("DELETE", `/api/v1/folders/${encodeURIComponent(id)}`),
    async moveThreads(threadIds, folderId) {
      const r = await send<ActionResult>("POST", "/api/v1/threads/actions", { threadIds, action: "move", folderId });
      return { items: r.items, undo: r.undo ?? null };
    },
    async threadCount(page) {
      const { view, mailboxId, domain, unread, folderId } = apiQuery(page);
      const query: { view: typeof view; mailboxId?: string; domain?: string; unread?: boolean; folderId?: string } = { view };
      if (view === "folder" && folderId) query.folderId = folderId;
      else if (mailboxId) query.mailboxId = mailboxId;
      else if (domain) query.domain = domain;
      if (unread) query.unread = true;
      return unwrap(client.GET("/api/v1/threads/count", { params: { query } }));
    },
    viewAction(action, page, before) {
      const { view, mailboxId, domain, unread, folderId } = apiQuery(page);
      const scope = view === "folder" && folderId ? { folderId } : mailboxId ? { mailboxId } : domain ? { domain } : {};
      return send<ViewActionResult>("POST", "/api/v1/threads/actions/all", { action, view, ...scope, ...(unread ? { unread: true } : {}), ...(before ? { before } : {}) });
    },
    async restoreThreads(undoToken) {
      return (await send<ActionResult>("POST", "/api/v1/threads/actions", { action: "restore", undoToken })).items;
    },
    emptyTrash: (scope = {}) =>
      send<EmptyTrashResult>("POST", "/api/v1/views/trash/empty", scope.mailboxId ? { mailboxId: scope.mailboxId } : scope.domain ? { domain: scope.domain } : {}),
    async identities() {
      return (await unwrap(client.GET("/api/v1/identities"))).items;
    },
    async draft(id) {
      return unwrap(client.GET("/api/v1/drafts/{id}", { params: { path: { id } } }));
    },
    createDraft: (input, key) => send<Draft>("POST", "/api/v1/drafts", input, key),
    updateDraft: (id, input, key) => send<Draft>("PUT", `/api/v1/drafts/${encodeURIComponent(id)}`, input, key),
    deleteDraft: (id) => send<void>("DELETE", `/api/v1/drafts/${encodeURIComponent(id)}`),
    unsubscribe: (messageId) => send<UnsubscribeResult>("POST", `/api/v1/messages/${encodeURIComponent(messageId)}/unsubscribe`),
    forwardMessage: (messageId, timeZone, key) => send<Draft>("POST", `/api/v1/messages/${encodeURIComponent(messageId)}/forward`, { timeZone }, key),
    upload(file) {
      const form = new FormData();
      form.append("file", file, file.name);
      return send<Upload>("POST", "/api/v1/uploads", form);
    },
    async sendDraft(id, when, key) {
      let serverNow: number | null = null;
      const result = await send<SendResult>("POST", `/api/v1/drafts/${encodeURIComponent(id)}/send`, when, key, (r) => {
        const date = Date.parse(r.headers.get("date") ?? "");
        serverNow = Number.isNaN(date) ? null : date;
      });
      // The Date header has whole seconds: the remaining time is only used to shorten the local countdown.
      return serverNow === null ? result : { ...result, remainingMs: Date.parse(result.sendAt) - serverNow };
    },
    async outbox(id) {
      return unwrap(client.GET("/api/v1/outbox/{id}", { params: { path: { id } } }));
    },
    cancelSend: (id) => send<void>("DELETE", `/api/v1/outbox/${encodeURIComponent(id)}`),
    async invitation(messageId) {
      return unwrap(client.GET("/api/v1/messages/{id}/invitation", { params: { path: { id: messageId } } }));
    },
    async respondInvitation(messageId, partstat, undoSeconds, key) {
      let serverNow: number | null = null;
      const result = await send<RespondResult>("POST", `/api/v1/messages/${encodeURIComponent(messageId)}/invitation/respond`, { partstat, undoSeconds }, key, (r) => {
        const date = Date.parse(r.headers.get("date") ?? "");
        serverNow = Number.isNaN(date) ? null : date;
      });
      return serverNow === null ? result : { ...result, remainingMs: Date.parse(result.sendAt) - serverNow };
    },
    async scheduledSends() {
      return (await unwrap(client.GET("/api/v1/outbox"))).items;
    },
    rescheduleSend: (id, sendAt) =>
      sendAt === "now" ? send<Outbox>("POST", `/api/v1/outbox/${encodeURIComponent(id)}/send-now`) : send<Outbox>("PATCH", `/api/v1/outbox/${encodeURIComponent(id)}`, { sendAt }),
    async dismissedAnnouncements() {
      return (await unwrap(client.GET("/api/v1/announcements/dismissed"))).ids;
    },
    dismissAnnouncement: (id) => send<void>("PUT", `/api/v1/announcements/${encodeURIComponent(id)}/dismissal`),
    async nudges({ mailboxId, domain }) {
      const query: { mailboxId?: string; domain?: string } = {};
      if (mailboxId) query.mailboxId = mailboxId;
      else if (domain) query.domain = domain;
      return (await unwrap(client.GET("/api/v1/nudges", { params: { query } }))).items;
    },
    dismissNudge: (id) => send<void>("PUT", `/api/v1/nudges/${encodeURIComponent(id)}/dismissal`),
    async nudgeDays() {
      return (await unwrap(client.GET("/api/v1/nudges/settings"))).days;
    },
    async setNudgeDays(days) {
      return (await send<{ days: NudgeDays }>("PUT", "/api/v1/nudges/settings", { days })).days;
    },
    autoReply: () => unwrap(client.GET("/api/v1/auto-reply")),
    setAutoReply: (input) => send<AutoReply>("PUT", "/api/v1/auto-reply", input),
    pushSettings: () => unwrap(client.GET("/api/v1/push/settings")),
    updatePushSettings: (input) => send<PushSettings>("PATCH", "/api/v1/push/settings", input),
    async pushTargets() {
      return (await unwrap(client.GET("/api/v1/push/targets"))).items;
    },
    subscribePush: (subscription) => send<PushTarget>("POST", "/api/v1/push/targets", subscription),
    removePushTarget: (id) => send<void>("DELETE", `/api/v1/push/targets/${encodeURIComponent(id)}`),
    testPush: () => send<void>("POST", "/api/v1/push/test"),
    aiSettings: () => unwrap(client.GET("/api/v1/ai/settings")),
    updateAiSettings: (input) => send<AiSettings>("PUT", "/api/v1/ai/settings", input),
    testAiKey: (apiKey) => send<AiTestResult>("POST", "/api/v1/ai/test", apiKey === undefined ? {} : { apiKey }),
    async oauthRequest(id) {
      return unwrap(client.GET("/api/v1/oauth/requests/{id}", { params: { path: { id } } }));
    },
    async decideOauthRequest(id, approve, scopes) {
      const r = await send<{ redirectTo: string }>("POST", `/api/v1/oauth/requests/${encodeURIComponent(id)}/decision`, { approve, ...(scopes ? { scopes } : {}) });
      return r.redirectTo;
    },
    connectedApps: () => unwrap(client.GET("/api/v1/connected-apps")),
    revokeConnectedApp: (id) => send<void>("DELETE", `/api/v1/connected-apps/${encodeURIComponent(id)}`),
    rules: async () => (await unwrap(client.GET("/api/v1/rules"))).items,
    createRule: (input, applyToExisting) => send<CreatedRule>("POST", "/api/v1/rules", { ...input, ...(applyToExisting ? { applyToExisting: true } : {}) }),
    updateRule: (id, input) => send<Rule>("PUT", `/api/v1/rules/${encodeURIComponent(id)}`, input),
    deleteRule: (id) => send<void>("DELETE", `/api/v1/rules/${encodeURIComponent(id)}`),
    reorderRules: async (ids) => (await send<{ items: Rule[] }>("PUT", "/api/v1/rules/order", { ids })).items,
    blockedSenders: async () => (await unwrap(client.GET("/api/v1/blocked-senders"))).items,
    blockSender: (address, wholeDomain) => send<BlockedSender>("POST", "/api/v1/blocked-senders", { address, ...(wholeDomain ? { wholeDomain: true } : {}) }),
    unblockSender: (id) => send<void>("DELETE", `/api/v1/blocked-senders/${encodeURIComponent(id)}`),
    removeConnectedAppScope: (id, scope) => send<void>("DELETE", `/api/v1/connected-apps/${encodeURIComponent(id)}/scopes/${encodeURIComponent(scope)}`),
    setAppSendEnabled: (enabled) => send<void>("PUT", "/api/v1/connected-apps/send", { enabled }),
    async appSends() {
      return (await unwrap(client.GET("/api/v1/connected-apps/sends"))).items;
    },
    async aiSummary(threadId) {
      return (await unwrap(client.GET("/api/v1/ai/summary", { params: { query: { threadId } } }))).summary;
    },
    async aiStream({ feature, body }, onText, signal) {
      const data = await stream(`/api/v1/ai/${feature}`, body, onText, () => undefined, signal);
      return { stopReason: String(data.stopReason), omittedBlocks: Number(data.omittedBlocks ?? 0), cut: data.cut === true };
    },
    async assistant(body, onText, onEvent, signal) {
      const data = await stream("/api/v1/ai/assistant", body, onText, (event, d) => onEvent({ ...d, type: event } as AssistantEvent), signal);
      const limit = data.limit;
      return { stopReason: String(data.stopReason), limit: limit === "steps" || limit === "tokens" || limit === "input" ? limit : null };
    },
  };
  return api;
}

/** `Retry-After` in seconds (the api sends delta-seconds); an HTTP date is converted; anything else is unknown. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}
