import { DraftStore, InvitationStore, MailboxStore, type FixtureError, fixtureBody, fixtureContacts, fixtureFolders, fixtureIdentities, fixtureMailboxes, fixtureMe, matchContacts, ThreadStore } from "./fixtures";
import { ApiError } from "./types";
import { domainOf } from "./threads";
import type { AiAssistRequest, AiSettings, AutoReply, BlockedSender, ConnectedApp, MailApi, NudgeDays, OauthRequest, PushTarget, Rule, RuleInput, StoredSummary } from "./types";

export interface FakeOptions {
  /** Artificial latency in ms (default 0). */
  delay?: number;
  /** Make every call fail, to exercise error states. */
  fail?: boolean;
  now?: () => number;
  /** Tenant colour overrides returned by me(), to exercise white-label theming. */
  tenantTokens?: Record<string, string>;
}

/** Synthetic answers of the fake AI (UI work without a backend): fixed text, never a model. */
function fakeAiReply(feature: AiAssistRequest["feature"], body: AiAssistRequest["body"]): string {
  if (feature === "summarize") return "- Ana predlaga sestanek v torek ob 9h.\n- Prosi za ponudbo do petka.\nOdprta vprašanja / naslednji koraki:\n- Potrdite termin.";
  if (feature === "draft-reply") return "Pozdravljeni,\n\nhvala za sporočilo. Torek ob 9h mi ustreza.\n\nLep pozdrav";
  return "text" in body ? `${body.text.trim()} (AI)` : "";
}

/** In-memory MailApi for UI work without a backend (NEXT_PUBLIC_DT_API=fake) and unit tests. */
export function createFakeApi(options: FakeOptions = {}): MailApi {
  const { delay = 0, fail = false, now = Date.now, tenantTokens } = options;
  const respond = <T>(value: () => T) =>
    new Promise<T>((resolve, reject) =>
      setTimeout(() => {
        if (fail) return reject(new Error("fake api failure"));
        // An error thrown by `value` (404, 409, …) rejects the call instead of escaping the timer.
        try {
          resolve(structuredClone(value()));
        } catch (error) {
          reject(error);
        }
      }, delay),
    );
  const store = new ThreadStore(now());
  const boxes = new MailboxStore(fixtureMailboxes(now()));
  // One reply reminder to look at (TASK-064): "Kosilo naslednji teden?", sent three days ago.
  store.nudged.set("00000000-0000-4000-8000-000000001008", { id: "50000000-0000-4000-8000-000000000001", days: 3 });
  store.domainOf = (id) => {
    const address = boxes.mailboxes.find((m) => m.id === id)?.address;
    return address === undefined ? undefined : domainOf(address);
  };
  /** As the api (ADR-049): a domain none of the user's mailboxes has is 404. */
  const knownScope = (scope: { mailboxId?: string | undefined; domain?: string | undefined }) => {
    if (scope.mailboxId && !boxes.mailboxes.some((m) => m.id === scope.mailboxId)) throw new ApiError(404, "not_found");
    if (scope.domain && !boxes.mailboxes.some((m) => domainOf(m.address) === scope.domain!.toLowerCase())) throw new ApiError(404, "not_found");
  };
  const mailboxResult = <T extends object>(r: T | FixtureError): T => {
    if ("status" in r && "code" in r) throw new ApiError(r.status, r.code, r.details);
    return r as T;
  };
  const drafts = new DraftStore(now, fixtureMe.mailboxes[0]!.id);
  const invitations = new InvitationStore(drafts);
  const check = <T>(result: T | "not_found" | "conflict" | "sending" | "sent"): T => {
    if (result === "not_found") throw new ApiError(404, "not_found");
    if (result === "conflict") throw new ApiError(409, "conflict", [{ field: "version", issue: "stale" }]);
    if (result === "sending" || result === "sent") throw new ApiError(409, "conflict", [{ field: "id", issue: result as string }]);
    return result;
  };
  const folderResult = <T,>(r: T | FixtureError): T => {
    if (r && typeof r === "object" && "status" in r && "code" in r && "details" in r) throw new ApiError(r.status, r.code, r.details);
    return r as T;
  };
  const announcementsClosed = new Set<string>();
  const nudgeDays = { value: 3 as NudgeDays };
  // Automatic reply (TASK-083): the api's main checks, so the form's error paths can be tried without a server.
  let autoReply: AutoReply = { enabled: false, startsAt: null, endsAt: null, subject: "", body: "", mailboxes: [], active: false };
  // Web Push (TASK-022): no server key in the fake, so the settings say push is not set up.
  const push = {
    hideContent: false,
    off: new Set<string>(),
    targets: [] as PushTarget[],
    settings: () => ({ publicKey: null, hideContent: push.hideContent, mailboxes: boxes.mailboxes.map((m) => ({ mailboxId: m.id, address: m.address, enabled: !push.off.has(m.id) })) }),
  };
  // AI (TASK-027): off until the user turns it on; keys starting `sk-ant-fake-valid-` pass, like the api's fake provider.
  const oauth = {
    requests: new Map<string, OauthRequest>([
      ["fake-request", { clientName: "Claude", kind: "dcr", clientRegisteredAt: new Date(now()).toISOString(), redirectHost: "claude.ai", loopbackOnly: false, scopes: ["mail.read", "drafts.write"], mailboxCount: 2, expiresAt: new Date(now() + 600_000).toISOString() }],
    ]),
    apps: [] as ConnectedApp[],
    sendEnabled: false,
  };
  // Rules and blocked senders (TASK-060): the api's validation that the settings form must show.
  const filters = { rules: [] as Rule[], blocked: [] as BlockedSender[] };
  const ownAddresses = () => boxes.mailboxes.map((m) => m.address.toLowerCase());
  const checkRule = (input: RuleInput) => {
    const c = input.conditions;
    const bad = (field: string, issue: string) => new ApiError(400, "validation_failed", [{ field, issue }]);
    if (![c.from, c.to, c.subject].some((v) => v && v.trim()) && !c.hasAttachment) throw bad("conditions", "required");
    if (!input.actions.markRead && !input.actions.star && !input.actions.moveTo) throw bad("actions", "required");
    if (input.actions.moveTo === "folder" && !input.mailboxId) throw bad("mailboxId", "required_for_folder");
    if (input.actions.moveTo === "folder" && !input.actions.folderId) throw bad("actions.folderId", "required");
    const trim = (v: string | null) => (v && v.trim() ? v.trim() : null);
    return { ...input, conditions: { ...c, from: trim(c.from), to: trim(c.to), subject: trim(c.subject) } };
  };
  const ai = { choice: null as AiSettings["choice"], key: null as string | null, managedAllowed: false, provider: "anthropic" as AiSettings["provider"], endpoint: { baseUrl: null as string | null, modelFast: null as string | null, modelSmart: null as string | null } };
  const OPENAI_DEFAULTS = { baseUrl: "https://api.openai.com/v1", modelFast: "gpt-5.6-luna", modelSmart: "gpt-5.6-terra" };
  const aiLabel = (key: string) => {
    if (ai.provider === "anthropic") return `Anthropic ••••${key.slice(-4)}`;
    const host = new URL(ai.endpoint.baseUrl ?? OPENAI_DEFAULTS.baseUrl).hostname;
    return `${host === "api.openai.com" ? "OpenAI" : host} ••••${key.slice(-4)}`;
  };
  const aiSettings = (): AiSettings => {
    const mode = ai.choice ?? "off";
    const reason = mode === "off" ? "off" : mode === "byok" && !ai.key ? "no_key" : mode === "managed" && !ai.managedAllowed ? "managed_not_allowed" : null;
    const start = new Date(Date.UTC(new Date(now()).getUTCFullYear(), new Date(now()).getUTCMonth(), 1));
    return {
      mode, choice: ai.choice, ready: reason === null, reason, provider: ai.provider,
      key: ai.key ? { label: aiLabel(ai.key), source: "user" } : null,
      endpoint: ai.provider === "openai" ? { ...ai.endpoint } : null,
      openaiDefaults: OPENAI_DEFAULTS,
      managedAllowed: ai.managedAllowed, managedAvailable: ai.managedAllowed,
      usage: { periodStart: start.toISOString(), periodEnd: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)).toISOString(), byokTokens: 0, managedTokens: 0, managedQuota: ai.managedAllowed ? 2_000_000 : null },
    };
  };
  // Stored summaries (TASK-028b): per thread, kept while AI stays on.
  const summaries = new Map<string, StoredSummary>();
  const checkAiKey = (key: string) => {
    if (!/^sk-(ant|proj)-fake-valid-/.test(key)) throw new ApiError(422, "ai_key_invalid");
  };
  const me = tenantTokens ? { ...fixtureMe, tenant: { ...fixtureMe.tenant, theme: { logoUrl: null, tokens: tenantTokens } } } : fixtureMe;
  return {
    // The footer's address follows the primary (TASK-036).
    me: () => respond(() => ({ ...me, user: { ...me.user, email: boxes.mailboxes.find((m) => m.isPrimary)?.address ?? me.user.email } })),
    // No server, no other writers: nothing to sync, no live stream.
    sync: (cursor) => respond(() => ({ changes: [], cursor, hasMore: false })),
    liveEvents: () => null,
    mailboxes: () => respond(() => boxes.list()),
    addMailbox: (input) => respond(() => mailboxResult(boxes.add(input))),
    updateMailbox: (id, input) => respond(() => mailboxResult(boxes.update(id, input))),
    removeMailbox: (id) =>
      respond(() => {
        const r = boxes.remove(id);
        if (r !== true) throw new ApiError(r.status, r.code, r.details);
        store.removeMailbox(id);
      }),
    syncNow: (mailboxId) => respond(() => mailboxResult(boxes.syncNow(mailboxId))),
    makePrimary: (id, password) => respond(() => mailboxResult(boxes.makePrimary(id, password))),
    signature: (id) => respond(() => mailboxResult(boxes.signature(id))),
    setSignature: (id, input) => respond(() => mailboxResult(boxes.setSignature(id, input))),
    previewSignature: (id, html, mode) => respond(() => mailboxResult(boxes.previewSignature(id, html, mode))),
    viewCounts: () => respond(() => store.viewCounts()),
    folders: (mailboxId) => respond(() => fixtureFolders(mailboxId, store)),
    signIn: () => respond(() => ({ userId: me.userId, mailboxId: me.mailboxes[0]!.id, created: false, csrfToken: me.csrfToken ?? "" })),
    signOut: () => respond(() => undefined),
    threads: (query) =>
      respond(() => {
        knownScope(query);
        store.wakeDue(now());
        return store.list(query);
      }),
    search: (query) =>
      respond(() => {
        knownScope(query);
        return store.search(query);
      }),
    suggestContacts: (q, limit) => respond(() => matchContacts(fixtureContacts, q, limit)),
    thread: (id) =>
      respond(() => {
        const d = store.detail(id);
        if (!d) throw new ApiError(404, "not_found");
        return d;
      }),
    messageBody: (id, images) =>
      respond(() => {
        const m = store.message(id);
        if (!m) throw new ApiError(404, "not_found");
        return fixtureBody(m, images);
      }),
    attachmentPreviewUrl: (id) => `/api/v1/attachments/${encodeURIComponent(id)}/preview`,
    attachmentPreviewText: () => respond(() => ({ text: "Zapisnik sestanka\n\n1. Pregled ponudbe\n2. Roki", truncated: false })),
    threadAction: (ids, action, _view, messageIds) =>
      respond(() => {
        try {
          return store.perform(ids, action, now(), messageIds);
        } catch {
          throw new ApiError(404, "not_found");
        }
      }),
    starMessages: (ids, star) =>
      respond(() => {
        try {
          return store.starMessages(ids, star);
        } catch {
          throw new ApiError(404, "not_found");
        }
      }),
    snoozeThreads: (ids, until) =>
      respond(() => {
        try {
          return store.snooze(ids, until, now());
        } catch {
          throw new ApiError(404, "not_found");
        }
      }),
    // User folders (TASK-067): the fixture store's, validated as the api does; a deleted folder turns its rules off.
    moveThreads: (threadIds, folderId) => respond(() => folderResult(store.moveToFolder(threadIds, folderId, now()))),
    createFolder: (input) => respond(() => folderResult(store.createFolder(input))),
    renameFolder: (id, name) => respond(() => folderResult(store.renameFolder(id, name))),
    deleteFolder: (id) =>
      respond(() => {
        folderResult(store.deleteFolder(id));
        let disabledRules = 0;
        filters.rules = filters.rules.map((r) => (r.actions.folderId === id ? (r.enabled && disabledRules++, { ...r, enabled: false, folderMissing: true, actions: { ...r.actions, folderId: null } }) : r));
        return { disabledRules };
      }),
    threadCount: (query) =>
      respond(() => {
        knownScope(query);
        return store.count(query, now());
      }),
    viewAction: (action, query) =>
      respond(() => {
        knownScope(query);
        return store.markAll(action, query);
      }),
    restoreThreads: (token) => respond(() => check(store.restore(token))),
    emptyTrash: (scope = {}) =>
      respond(() => {
        knownScope(scope);
        return store.emptyTrash(scope);
      }),
    identities: () => respond(() => fixtureIdentities(now(), boxes.mailboxes, boxes.signatures)),
    draft: (id) => respond(() => check(drafts.get(id))),
    createDraft: (input) => respond(() => drafts.create(input)),
    updateDraft: (id, input) => respond(() => check(drafts.update(id, input))),
    deleteDraft: (id) =>
      respond(() => {
        const r = drafts.remove(id);
        check(r === "sending" ? r : r ? true : "not_found");
      }),
    upload: (file) => respond(() => drafts.upload(file.name, file.type, file.size)),
    unsubscribe: (messageId) =>
      respond(() => {
        const r = store.unsubscribe(messageId, now());
        if (r === "none") throw new ApiError(409, "conflict", [{ field: "id", issue: "no_unsubscribe" }]);
        if (!r) throw new ApiError(404, "not_found");
        return r;
      }),
    forwardMessage: (messageId) =>
      respond(() => {
        const m = store.message(messageId);
        const d = m ? store.detail(m.threadId) : null;
        if (!m || !d) throw new ApiError(404, "not_found");
        const identity = fixtureIdentities(now(), boxes.mailboxes, boxes.signatures).find((i) => i.mailboxId === d.mailboxId);
        return drafts.forward(m, fixtureBody(m, "blocked"), d.subject, d.mailboxId, identity?.signatureOnReply ? identity.signatureHtml : null, identity?.signatureMode);
      }),
    sendDraft: (id, when) =>
      respond(() => {
        const r = drafts.send(id, when);
        if (r === "past" || r === "too_far") throw new ApiError(400, "validation_failed", [{ field: "sendAt", issue: r }]);
        if (r === "required") throw new ApiError(400, "validation_failed", [{ field: "to", issue: "required" }]);
        if (r === "attachments_pending") throw new ApiError(409, "conflict", [{ field: "attachmentIds", issue: "pending" }]);
        if (r === "attachments_failed") throw new ApiError(400, "validation_failed", [{ field: "attachmentIds", issue: "failed" }]);
        if (r === "attachments_too_large") throw new ApiError(400, "validation_failed", [{ field: "attachmentIds", issue: "too_large" }]);
        return check(r);
      }),
    outbox: (id) => respond(() => check(drafts.outboxRow(id))),
    invitation: (messageId) => respond(() => check(invitations.get(messageId))),
    respondInvitation: (messageId, partstat, undoSeconds) =>
      respond(() => {
        const r = invitations.respond(messageId, partstat, undoSeconds);
        if (r === "not_invited") throw new ApiError(409, "conflict", [{ field: "invitation", issue: r }]);
        return check(r);
      }),
    scheduledSends: () => respond(() => drafts.scheduledList()),
    rescheduleSend: (id, at) =>
      respond(() => {
        const r = drafts.reschedule(id, at);
        if (r === "not_found") throw new ApiError(404, "not_found");
        if (r === "past" || r === "too_far") throw new ApiError(400, "validation_failed", [{ field: "sendAt", issue: r }]);
        if (typeof r === "string") throw new ApiError(409, "conflict", [{ field: "id", issue: r }]);
        return r;
      }),
    cancelSend: (id) =>
      respond(() => {
        const r = drafts.cancel(id);
        if (r === "not_found") throw new ApiError(404, "not_found");
        if (r !== true) throw new ApiError(409, "conflict", [{ field: "id", issue: r }]);
      }),
    oauthRequest: (id) =>
      respond(() => {
        const r = oauth.requests.get(id);
        if (!r) throw new ApiError(404, "not_found");
        return r;
      }),
    decideOauthRequest: (id, approve, scopes) =>
      respond(() => {
        const r = oauth.requests.get(id);
        if (!r) throw new ApiError(404, "not_found");
        oauth.requests.delete(id);
        if (!approve) return `https://${r.redirectHost}/cb?error=access_denied`;
        const granted: ConnectedApp["scopes"] = ["mail.read", ...(scopes ?? r.scopes.filter((s) => s !== "mail.send")).filter((s) => s !== "mail.read")];
        oauth.apps.unshift({ id: crypto.randomUUID(), clientName: r.clientName, redirectHost: r.redirectHost, scopes: granted, createdAt: new Date(now()).toISOString(), lastUsedAt: null });
        return `https://${r.redirectHost}/cb?code=fake`;
      }),
    connectedApps: () => respond(() => ({ items: oauth.apps, connectorUrl: "https://dtmail.example/api/mcp", sendEnabled: oauth.sendEnabled })),
    removeConnectedAppScope: (id, scope) =>
      respond(() => {
        const a = oauth.apps.find((x) => x.id === id);
        if (!a || scope === "mail.read" || !a.scopes.includes(scope)) throw new ApiError(404, "not_found");
        a.scopes = a.scopes.filter((s) => s !== scope);
      }),
    setAppSendEnabled: (enabled) =>
      respond(() => {
        oauth.sendEnabled = enabled;
      }),
    appSends: () => respond(() => []),
    rules: () => respond(() => filters.rules),
    createRule: (input, applyToExisting) =>
      respond(() => {
        const clean = checkRule(input);
        const at = new Date(now()).toISOString();
        const rule: Rule = { ...clean, id: crypto.randomUUID(), position: filters.rules.length, folderMissing: false, createdAt: at, updatedAt: at };
        filters.rules.push(rule);
        return { ...rule, queued: applyToExisting ? 1 : 0 };
      }),
    updateRule: (id, input) =>
      respond(() => {
        const i = filters.rules.findIndex((r) => r.id === id);
        if (i < 0) throw new ApiError(404, "not_found");
        filters.rules[i] = { ...filters.rules[i]!, ...checkRule(input), updatedAt: new Date(now()).toISOString() };
        return filters.rules[i]!;
      }),
    deleteRule: (id) =>
      respond(() => {
        const i = filters.rules.findIndex((r) => r.id === id);
        if (i < 0) throw new ApiError(404, "not_found");
        filters.rules.splice(i, 1);
      }),
    reorderRules: (ids) =>
      respond(() => {
        if (ids.length !== filters.rules.length || ids.some((id) => !filters.rules.some((r) => r.id === id))) throw new ApiError(400, "validation_failed", [{ field: "ids", issue: "mismatch" }]);
        filters.rules = ids.map((id, position) => ({ ...filters.rules.find((r) => r.id === id)!, position }));
        return filters.rules;
      }),
    blockedSenders: () => respond(() => filters.blocked),
    blockSender: (address, wholeDomain) =>
      respond(() => {
        const a = address.trim().toLowerCase();
        const domain = a.slice(a.lastIndexOf("@") + 1);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) throw new ApiError(400, "validation_failed", [{ field: "address", issue: "invalid" }]);
        if (ownAddresses().includes(a)) throw new ApiError(400, "validation_failed", [{ field: "address", issue: "own_address" }]);
        if (wholeDomain && ownAddresses().some((o) => o.endsWith(`@${domain}`) || o.endsWith(`.${domain}`))) throw new ApiError(400, "validation_failed", [{ field: "address", issue: "own_domain" }]);
        const kind = wholeDomain ? ("domain" as const) : ("address" as const);
        const value = wholeDomain ? domain : a;
        const found = filters.blocked.find((b) => b.kind === kind && b.value === value);
        if (found) return found;
        const entry: BlockedSender = { id: crypto.randomUUID(), kind, value, createdAt: new Date(now()).toISOString() };
        filters.blocked.unshift(entry);
        return entry;
      }),
    unblockSender: (id) =>
      respond(() => {
        const i = filters.blocked.findIndex((b) => b.id === id);
        if (i < 0) throw new ApiError(404, "not_found");
        filters.blocked.splice(i, 1);
      }),
    revokeConnectedApp: (id) =>
      respond(() => {
        const i = oauth.apps.findIndex((a) => a.id === id);
        if (i < 0) throw new ApiError(404, "not_found");
        oauth.apps.splice(i, 1);
      }),
    nudges: (scope) => respond(() => store.nudges(scope, now())),
    dismissNudge: (id) =>
      respond(() => {
        if (!store.dismissNudge(id)) throw new ApiError(404, "not_found");
      }),
    nudgeDays: () => respond(() => nudgeDays.value),
    autoReply: () => respond(() => structuredClone(autoReply)),
    setAutoReply: (input) =>
      respond(() => {
        const bad = (field: string, issue: string) => new ApiError(400, "validation_failed", [{ field, issue }]);
        if (input.mailboxes.some((m) => !boxes.mailboxes.some((b) => b.id === m.mailboxId))) throw bad("mailboxes", "unknown_mailbox");
        if (input.enabled && !input.mailboxes.length) throw bad("mailboxes", "required");
        if (input.mailboxes.some((m) => m.body === null) && !input.body.trim()) throw bad("body", "required");
        if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) throw bad("endsAt", "before_start");
        if (input.enabled && input.endsAt && new Date(input.endsAt).getTime() <= now()) throw bad("endsAt", "past");
        const t = now();
        const open = (!input.startsAt || new Date(input.startsAt).getTime() <= t) && (!input.endsAt || t < new Date(input.endsAt).getTime());
        autoReply = { ...structuredClone(input), active: input.enabled && input.mailboxes.length > 0 && open };
        return structuredClone(autoReply);
      }),
    setNudgeDays: (days) =>
      respond(() => {
        nudgeDays.value = days;
        if (days === 0) store.nudged.clear();
        return days;
      }),
    dismissedAnnouncements: () => respond(() => [...announcementsClosed]),
    dismissAnnouncement: (id) =>
      respond(() => {
        announcementsClosed.add(id);
      }),
    pushSettings: () => respond(() => push.settings()),
    updatePushSettings: (input) =>
      respond(() => {
        for (const m of input.mailboxes ?? []) if (!boxes.mailboxes.some((b) => b.id === m.mailboxId)) throw new ApiError(404, "not_found");
        if (input.hideContent !== undefined) push.hideContent = input.hideContent;
        for (const m of input.mailboxes ?? []) push.off[m.enabled ? "delete" : "add"](m.mailboxId);
        return push.settings();
      }),
    pushTargets: () => respond(() => push.targets),
    subscribePush: () =>
      respond(() => {
        const target = { id: crypto.randomUUID(), kind: "webpush" as const, label: "Chrome · Linux", createdAt: new Date(now()).toISOString(), lastSuccessAt: null, failing: false, stale: false };
        push.targets.unshift(target);
        return target;
      }),
    removePushTarget: (id) =>
      respond(() => {
        const i = push.targets.findIndex((t) => t.id === id);
        if (i < 0) throw new ApiError(404, "not_found");
        push.targets.splice(i, 1);
      }),
    testPush: () =>
      respond(() => {
        if (push.targets.length === 0) throw new ApiError(409, "conflict", [{ field: "devices", issue: "none" }]);
      }),
    aiSettings: () => respond(aiSettings),
    updateAiSettings: (input) =>
      respond(() => {
        const provider = input.provider ?? ai.provider;
        if (provider !== ai.provider && ai.key && input.apiKey === undefined && !input.removeKey) throw new ApiError(400, "validation_failed", [{ field: "apiKey", issue: "required" }]);
        const blank = (v: string | null | undefined) => (v === undefined ? undefined : v === null || !v.trim() ? null : v.trim());
        const baseUrl = blank(input.baseUrl);
        if (baseUrl && !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(baseUrl)) throw new ApiError(400, "validation_failed", [{ field: "baseUrl", issue: baseUrl.startsWith("http:") ? "not_https" : "not_allowed" }]);
        if (input.apiKey !== undefined) {
          checkAiKey(input.apiKey);
          ai.key = input.apiKey;
        }
        if (provider !== ai.provider) ai.endpoint = { baseUrl: null, modelFast: null, modelSmart: null };
        ai.provider = provider;
        if (provider === "openai") {
          if (baseUrl !== undefined) ai.endpoint.baseUrl = baseUrl === OPENAI_DEFAULTS.baseUrl ? null : (baseUrl?.replace(/\/+$/, "") ?? null);
          const mf = blank(input.modelFast);
          const ms = blank(input.modelSmart);
          if (mf !== undefined) ai.endpoint.modelFast = mf;
          if (ms !== undefined) ai.endpoint.modelSmart = ms;
        }
        if (input.removeKey) {
          ai.key = null;
          if (ai.choice === "byok") ai.choice = "off";
        }
        if (input.mode !== undefined) {
          if (input.mode === "byok" && !ai.key) throw new ApiError(400, "validation_failed", [{ field: "mode", issue: "no_key" }]);
          if (input.mode === "managed" && !ai.managedAllowed) throw new ApiError(400, "validation_failed", [{ field: "mode", issue: "managed_not_allowed" }]);
          ai.choice = input.mode;
        }
        if (aiSettings().mode === "off") summaries.clear();
        return aiSettings();
      }),
    async aiStream({ feature, body }, onText, signal) {
      await respond(() => {
        if (!aiSettings().ready) throw new ApiError(403, "ai_off", [{ field: "mode", issue: "off" }]);
      });
      const reply = fakeAiReply(feature, body);
      for (const piece of reply.match(/[\s\S]{1,12}/g) ?? []) {
        if (signal?.aborted) throw signal.reason;
        await new Promise((r) => setTimeout(r, 15));
        onText(piece);
      }
      if (feature === "summarize") {
        const { threadId, locale } = body as { threadId: string; locale?: "sl" | "en" };
        const last = store.detail(threadId)?.messages.filter((m) => !m.draft).at(-1);
        if (last) summaries.set(threadId, { text: reply.trim(), createdAt: new Date(now()).toISOString(), language: locale ?? "sl", basedOnMessageId: last.id, omittedBlocks: 0, newMessages: 0 });
      }
      return { stopReason: "end", omittedBlocks: 0, cut: false };
    },
    async assistant(body, onText, onEvent, signal) {
      // A synthetic turn (UI work without a backend): one search, the newest inbox thread read, a fixed answer.
      const top = await respond(() => {
        if (!aiSettings().ready) throw new ApiError(403, "ai_off", [{ field: "mode", issue: "off" }]);
        return store.list({ view: "inbox", limit: 1, ...(body.mailboxId ? { mailboxId: body.mailboxId } : {}) }).items[0];
      });
      const step = async (name: string) => {
        if (signal?.aborted) throw signal.reason;
        onEvent({ type: "tool", name, phase: "start" });
        await new Promise((r) => setTimeout(r, 300));
        onEvent({ type: "tool", name, phase: "end", ok: true });
      };
      await step("search_mail");
      if (top) {
        await step("get_thread");
        onEvent({ type: "source", threadId: top.id, mailboxId: top.mailboxId, subject: top.subject, from: top.participants[0]?.name ?? top.participants[0]?.address ?? null, date: top.lastMessageAt });
      }
      for (const piece of "To je odgovor demo pomočnika (brez modela).".match(/[\s\S]{1,12}/g) ?? []) {
        if (signal?.aborted) throw signal.reason;
        await new Promise((r) => setTimeout(r, 15));
        onText(piece);
      }
      return { stopReason: "end", limit: null };
    },
    aiSummary: (threadId) =>
      respond(() => {
        if (!store.detail(threadId)) throw new ApiError(404, "not_found");
        return summaries.get(threadId) ?? null;
      }),
    testAiKey: (apiKey) =>
      respond(() => {
        const key = apiKey ?? ai.key;
        if (!key) throw new ApiError(409, "conflict");
        checkAiKey(key);
        return { ok: true, label: aiLabel(key) };
      }),
  };
}
