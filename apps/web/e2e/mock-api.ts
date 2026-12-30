import type { Page, Route } from "@playwright/test";
import { DraftStore, InvitationStore, MailboxStore, fixtureBody, fixtureContacts, matchContacts, fixtureFolders, fixtureIdentities, fixtureMailboxes, fixtureMe, PIXEL_PNG_BASE64, ThreadStore } from "../app/_lib/api/fixtures";
import type { AttachmentMeta, AutoReply, AutoReplyInput, ContactSuggestion, DraftInput, Identity, Invitation, Mailbox, NudgeDays, View } from "../app/_lib/api/types";
import { domainOf, MOVES, type ThreadAction } from "../app/_lib/api/threads";
import { ANNOUNCEMENTS } from "../app/_lib/announcements";
import { sanitizeHtmlSignature } from "@dt-mail/mail-html";
import type { SignatureCleaner } from "../app/_lib/api/fixtures";

/**
 * The api's own cleaning of an HTML signature (TASK-041b): what the e2e tests see is what the api would store. A simple
 * signature is only trimmed, as before (its tests check what the editor sends).
 */
const cleanSignature: SignatureCleaner = (html, mode) =>
  mode === "html" ? sanitizeHtmlSignature(html) : { html: html.trim(), removed: { tags: [], attributes: [], styles: [], images: 0, links: 0 } };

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
  /** Thread actions and emptying Trash answer 500 (to test rollback). */
  actionsFail?: boolean;
  /** Folder writes answer 503, as when the mail server cannot be reached (TASK-067). */
  folderUnavailable?: boolean;
  /** Moves answer 400 `not_supported`, as the api does before TASK-013-2. */
  movesNotSupported?: boolean;
  /** Trash answers 409 `trash_folder_not_created` (the server refused to create the Trash folder, ADR-044). */
  trashRefused?: boolean;
  /** Every thread list answers empty. */
  noThreads?: boolean;
  /** Pages after the first answer 503. */
  failNextPages?: boolean;
  /** Replace the body of every HTML message (security tests: what if the sanitiser let this through?). */
  htmlOverride?: string | ((images: "blocked" | "shown", origin: string) => string);
  /** Every body is this plain text (no HTML part), whatever the fixture message (TASK-016f). */
  textOverride?: string;
  /** Proxied images answer after this many milliseconds (to test sizing after late image loads). */
  imageDelayMs?: number;
  /** Draft saves (POST/PUT) answer this status (e.g. 500, 400) while true; flip `state.draftsFail` to recover. */
  draftsFail?: number;
  /** Uploads answer 500. */
  uploadsFail?: boolean;
  /** The next draft write is applied but its response is lost (502), as behind a failing proxy. */
  loseNextDraftResponse?: boolean;
  /** POST /drafts/:id/send answers 429 with this Retry-After (seconds) while `state.sendLimited` is set. */
  sendRateLimited?: number;
  /** Change the identities (e.g. give a second mailbox a signature). */
  identities?: (ids: Identity[]) => Identity[];
  /** Change the fixture mailboxes (e.g. one in `syncState: "error"`, or only one mailbox). */
  mailboxes?: (boxes: Mailbox[]) => Mailbox[];
  /** POST /mailboxes, PATCH /mailboxes/:id and POST /mailboxes/:id/primary answer this error instead (429 adds `Retry-After`), while set. */
  mailboxWriteError?: { status: number; code: string; details?: { field: string; issue: string }[]; retryAfter?: number };
  /** DELETE /mailboxes/:id answers this status (e.g. 500). */
  mailboxRemoveFails?: number;
  /** POST /mailboxes/sync-now answers this status (e.g. 500) instead (TASK-071). */
  syncNowFails?: number;
  /** DELETE /outbox/:id answers 409 with this issue (e.g. "expired": the server's window ended first). */
  cancelConflict?: string;
  /** The address book GET /contacts/suggest answers from (default `fixtureContacts`); matching as the api does it (TASK-039). */
  contacts?: ContactSuggestion[];
  /** GET /contacts/suggest answers 500. */
  suggestFails?: boolean;
  /** GET /contacts/suggest answers after this many milliseconds (to test that a late answer for old text is ignored). */
  suggestDelayMs?: (q: string) => number;
  /**
   * GET /sync/events serves a stream (TASK-017): `ready` with the head cursor, `changes` when `state.change()` ran since
   * the last connection; each answer ends, so the browser reconnects after 300 ms. Off: 204 (no live stream).
   */
  live?: boolean;
  /** Attachment preview (TASK-053): more attachments on the last message of a thread (e.g. a text file, a failing image). */
  extraAttachments?: (threadId: string) => AttachmentMeta[];
  /**
   * Meeting invitations by message id (TASK-063): GET /messages/:id/invitation serves them, POST …/respond answers
   * through the drafts' outbox. Give the message a calendar attachment with `extraAttachments` so the card asks.
   */
  invitations?: Record<string, Invitation>;
  /** Announcements (TASK-052): ids already closed by this user. */
  dismissed?: string[];
  /**
   * Announcements in their date window show (announcements specs only). Default: every announcement counts as closed, so
   * a greeting whose window contains the day the suite runs (e.g. 20 Dec 2026 – 6 Jan 2027) never covers other specs.
   */
  showAnnouncements?: boolean;
  /** GET /announcements/dismissed answers 500 (the dialog must then stay away). */
  announcementsFail?: boolean;
  /** GET /announcements/dismissed answers after this many milliseconds (to open a composer before the dialog is due). */
  announcementsDelayMs?: number;
  /** Web Push (TASK-022-5): the server key `GET /push/settings` serves; null = push not set up. Default: a key. */
  pushKey?: string | null;
  /** AI settings (TASK-027): the managed plan is allowed and available, with this month's tokens used and the quota. Default: not allowed. */
  aiManaged?: { used: number; quota: number };
  /** `PUT /ai/settings` and `POST /ai/test` answer with this error once per entry (queue), before checking the key. */
  aiErrors?: { status: number; code: string }[];
  /** TASK-028: AI starts on (own key saved, mode byok). */
  aiOn?: boolean;
  /** TASK-028: the streamed features answer with this error (JSON refusal) once per entry, or `stream: true` as `event: error` after one delta. */
  aiStreamErrors?: { status: number; code: string; stream?: boolean }[];
  /** TASK-028: the answers' text per feature (default: fixed synthetic text); `omittedBlocks` for the summary. */
  aiReplies?: Partial<Record<"summarize" | "draft-reply" | "rewrite", string>>;
  aiOmitted?: number;
  /** TASK-029: the assistant's turn as SSE events (default: search, read the fixture thread, a draft, a proposal, an answer). */
  aiAssistant?: (body: Record<string, unknown>, state: MockState) => [string, unknown][];
}

/** A syntactically valid VAPID public key (65 bytes, base64url); never used to sign anything. */
export const MOCK_VAPID_KEY = `B${"A".repeat(86)}`;

export interface MockState {
  signedIn: boolean;
  /** AI settings state and every call that touched it (TASK-027); `keyPut` holds what a PUT body carried, to prove where a key travels. */
  ai: {
    streams: { feature: string; body: Record<string, unknown> }[];
    choice: "off" | "byok" | "managed" | null;
    key: string | null;
    /** TASK-073: provider of the key and the OpenAI-compatible endpoint (null fields = defaults). */
    provider: "anthropic" | "openai";
    endpoint: { baseUrl: string | null; modelFast: string | null; modelSmart: string | null };
    puts: { body: Record<string, unknown>; url: string; csrf: string | null }[];
    tests: { body: Record<string, unknown>; url: string }[];
    urls: string[];
    /** Stored summaries by thread id (TASK-028b): written by a finished summarize, read by GET /ai/summary; tests may set them. */
    summaries: Map<string, { text: string; createdAt: string; language: "sl" | "en"; basedOnMessageId: string; omittedBlocks: number; newMessages: number }>;
  };
  /** Reply reminders (TASK-064): the user's days setting and every write (set reminders in `threads.nudged`). */
  nudges: { days: NudgeDays; puts: { path: string; body: unknown; csrf: string | null }[]; reads: URLSearchParams[] };
  /** Automatic reply (TASK-083): the stored setting and the PUT bodies with their CSRF header. */
  autoReply: { value: AutoReply; puts: { body: AutoReplyInput; csrf: string | null }[] };
  /** Closed announcements and the calls that touched them (TASK-052). */
  announcements: { dismissed: Set<string>; reads: number; puts: { id: string; csrf: string | null }[] };
  /** Web Push state and the calls that changed it (TASK-022-5). */
  push: {
    hideContent: boolean;
    off: Set<string>;
    targets: { id: string; kind: "webpush"; label: string; createdAt: string; lastSuccessAt: string | null; failing: boolean; stale: boolean }[];
    subscribes: { endpoint: string; csrf: string | null }[];
    patches: unknown[];
    tests: number;
  };
  /** CSRF header seen on each sign-out. */
  signOutCsrf: (string | null)[];
  /** Number of GET /me requests. */
  meCalls: number;
  /** Address of the signed-in user (sign-in switches it, to catch data from a previous user). */
  email: string;
  threads: ThreadStore;
  /** The user's mailboxes with the add / new-password rules (fixtures `MailboxStore`). */
  mailboxes: MailboxStore;
  /** Bodies of POST /mailboxes and PATCH /mailboxes/:id, with method, CSRF and Idempotency-Key headers. */
  mailboxWrites: { method: string; id: string | null; body: Record<string, unknown>; csrf: string | null; key: string | null }[];
  mailboxWriteError: MockOptions["mailboxWriteError"] | null;
  /** DELETE /mailboxes/:id requests with their CSRF header. */
  mailboxRemovals: { id: string; csrf: string | null }[];
  /** Bodies of PUT /mailboxes/:id/signature with the CSRF header (TASK-041). */
  signatureWrites: { id: string; body: Record<string, unknown>; csrf: string | null }[];
  /** Bodies of POST /mailboxes/:id/signature/preview (TASK-041b). */
  signaturePreviews: { id: string; body: { html: string; mode: "simple" | "html" }; csrf: string | null }[];
  /** DELETE /mailboxes/:id answers this status (500 …) while set. */
  mailboxRemoveFails: number | null;
  /** POST /mailboxes/sync-now requests (TASK-071), with their CSRF header. */
  syncNows: { body: Record<string, unknown>; csrf: string | null }[];
  /** POST /mailboxes/sync-now answers this status while set. */
  syncNowFails: number | null;
  /**
   * While true, a sync-now request is answered but the "worker" has not run: GET /mailboxes keeps the old `lastSyncedAt`
   * until `releaseSyncNow()` (the button keeps spinning meanwhile).
   */
  syncNowHeld: boolean;
  releaseSyncNow(): void;
  /** `mailboxId` of each GET /folders, in order (null = all). */
  folderQueries: (string | null)[];
  /** Folder writes (TASK-067): POST /folders, PATCH and DELETE /folders/:id, with their CSRF header. */
  folderWrites: { method: string; id: string | null; body: unknown; csrf: string | null }[];
  /** Query strings of GET /threads, in order. */
  listQueries: URLSearchParams[];
  /** Query strings of GET /search, in order (synthetic fixture words only). */
  searchQueries: URLSearchParams[];
  /** Query strings of GET /contacts/suggest, in order (synthetic words only), with the time each arrived. */
  suggestQueries: { q: string; limit: number; at: number }[];
  /** Paths of GET /img/<token> (proxied images actually loaded). */
  imageLoads: string[];
  /** Bodies of POST /threads/actions, with their CSRF header. */
  actions: { threadIds: string[]; action: ThreadAction | "restore" | "snooze" | "unsnooze"; undoToken?: string; view?: string; messageIds?: string[]; until?: string; csrf: string | null }[];
  /** Bodies of POST /messages/actions (TASK-082), with their CSRF header. */
  messageActions: { messageIds: string[]; action: "star" | "unstar"; csrf: string | null }[];
  /** Bodies of POST /threads/actions/all (TASK-045), with their CSRF header. */
  viewActions: { body: Record<string, unknown>; csrf: string | null }[];
  /** Query strings of GET /threads/count, in order. */
  countQueries: URLSearchParams[];
  /** Bodies of POST /views/trash/empty, with their CSRF header. */
  trashEmpties: { body: { mailboxId?: string; domain?: string }; csrf: string | null }[];
  drafts: DraftStore;
  /** Every draft write: method, id (PUT/DELETE), body, CSRF header. */
  draftWrites: { method: string; id: string | null; body: (DraftInput & { version?: number }) | null; csrf: string | null; key: string | null }[];
  /** POST /messages/:id/forward requests (TASK-018d). */
  forwards: { messageId: string; body: Record<string, unknown>; csrf: string | null; key: string | null }[];
  /** POST /messages/:id/unsubscribe requests (TASK-061); `unsubscribeFails`: answer the next ones with 502 unsubscribe_failed. */
  unsubscribes: { messageId: string; csrf: string | null }[];
  unsubscribeFails: number;
  /** Multipart uploads: filename, size, CSRF header. */
  uploads: { filename: string; size: number; csrf: string | null }[];
  draftsFail: number | null;
  loseNextDraftResponse: boolean;
  /** Send requests: draft, undo window, CSRF and Idempotency-Key headers. */
  sends: { draftId: string; body: unknown; csrf: string | null; key: string | null }[];
  /** DELETE /outbox/:id requests (undo). */
  cancels: string[];
  /** Invitations and their answers (TASK-063); `responds` are the POST …/invitation/respond bodies with their key. */
  invitations: InvitationStore;
  responds: { messageId: string; body: Record<string, unknown>; key: string | null }[];
  sendLimited: number | null;
  /** The next send is applied but its response is lost (502); a retry with the same key is replayed. */
  loseNextSendResponse: boolean;
  /**
   * The next send requests fail this way, one entry each (TASK-018c): `network` aborts the connection, a number answers
   * that status (409 with `code`/`issue`); `applied` first schedules the send (the answer is lost after the work).
   */
  sendFailures: { fail: "network" | number; code?: string; issue?: string; applied?: boolean }[];
  /** While set, draft writes (POST/PUT) wait for this promise before they are answered: an autosave in flight. */
  holdDraftWrites: Promise<void> | null;
  /** Milliseconds added to the mock's clock (tests move it together with `page.clock`). */
  skew: number;
  /** The change log behind GET /sync (cursor `c<seq>`). */
  changes: { seq: string; entity: "thread" | "message" | "label" | "mailbox"; entityId: string; op: "upsert" | "delete"; at: string }[];
  /** Appends a change record and notifies the next stream connection. */
  change(entity: "thread" | "message" | "label" | "mailbox", entityId: string): void;
  /** Cursors of GET /sync, in order. */
  syncQueries: string[];
  /** Number of GET /sync/events. */
  streamOpens: number;
}

const error = (route: Route, status: number, code: string, details?: { field: string; issue: string }[]) =>
  route.fulfill({ status, json: { error: { code, message: code, requestId: "00000000-0000-4000-8000-000000000000", ...(details ? { details } : {}) } } });
/** 409 on a frozen draft or an outbox row that can no longer be undone (api.md §Send). */
const conflict = (route: Route, issue: string) =>
  route.fulfill({ status: 409, json: { error: { code: "conflict", message: "conflict", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "id", issue }] } } });

/** The assistant's default turn (TASK-029): the newest inbox thread read and cited, a reply draft to a new address, an archive proposal. */
export function defaultAssistantTurn(body: Record<string, unknown>, state: MockState): [string, unknown][] {
  const inbox = state.threads.list({ view: "inbox", limit: 50 }).items;
  const question = String((body.messages as { text: string }[] | undefined)?.at(-1)?.text ?? "");
  if (/^arhiviraj/i.test(question)) {
    // A follow-up that only asks for an action: a short line and one proposal for another thread.
    const other = inbox.find((th) => th.subject?.includes("Obračun")) ?? inbox[1]!;
    const who = other.participants[0]?.name || other.participants[0]?.address || null;
    return [
      ["tool", { name: "propose_action", phase: "start" }],
      ["proposal", { id: "00000000-0000-4000-8000-0000000000a2", action: "archive", threadIds: [other.id], threads: [{ threadId: other.id, subject: other.subject, from: who }], folderId: null, folderName: null }],
      ["tool", { name: "propose_action", phase: "end", ok: true }],
      ["delta", { text: "Predlagam arhiviranje tega pogovora." }],
      ["done", { stopReason: "end", limit: null, steps: 2, inputTokens: 50, outputTokens: 10, model: "m", mode: "byok" }],
    ];
  }
  const thread = inbox.find((th) => th.subject?.includes("Termin")) ?? inbox[0]!;
  const from = thread.participants[0]?.name || thread.participants[0]?.address || null;
  const draft = state.drafts.create({
    mailboxId: thread.mailboxId, replyToMessageId: null, forwardOfMessageId: null, to: [{ name: null, address: "novi.naslov@zunanji.test" }], cc: [], bcc: [],
    subject: `Re: ${thread.subject ?? ""}`.replace(/^Re: Re: /, "Re: "), html: "<p>Pozdravljeni,</p><p>četrtek ob desetih mi ustreza.</p>", text: "Pozdravljeni,\n\nčetrtek ob desetih mi ustreza.", attachmentIds: [],
  });
  return [
    ["tool", { name: "search_mail", phase: "start" }],
    ["tool", { name: "search_mail", phase: "end", ok: true }],
    ["tool", { name: "get_thread", phase: "start" }],
    ["source", { threadId: thread.id, mailboxId: thread.mailboxId, subject: thread.subject, from, date: thread.lastMessageAt }],
    ["tool", { name: "get_thread", phase: "end", ok: true }],
    ["tool", { name: "prepare_draft", phase: "start" }],
    ["draft", { draftId: draft.id, mailboxId: draft.mailboxId, replyToMessageId: null, to: ["novi.naslov@zunanji.test"], subject: draft.subject, excerpt: "Pozdravljeni,\n\nčetrtek ob desetih mi ustreza.", newRecipients: ["novi.naslov@zunanji.test"] }],
    ["tool", { name: "prepare_draft", phase: "end", ok: true }],
    ["tool", { name: "propose_action", phase: "start" }],
    ["proposal", { id: "00000000-0000-4000-8000-0000000000a1", action: "archive", threadIds: [thread.id], threads: [{ threadId: thread.id, subject: thread.subject, from }], folderId: null, folderName: null }],
    ["tool", { name: "propose_action", phase: "end", ok: true }],
    ["delta", { text: `${from ?? "Pošiljatelj"} predlaga termin v četrtek ob desetih. ` }],
    ["delta", { text: "Osnutek odgovora je pripravljen." }],
    ["done", { stopReason: "end", limit: null, steps: 5, inputTokens: 100, outputTokens: 20, model: "m", mode: "byok" }],
  ];
}

/** Answers /api/v1 in the browser with the shared fixtures, so e2e runs the real (live) client without a backend. */
export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockState> {
  const clock = { skew: 0 };
  /** Sync-now requests the held "worker" has not run yet (`mailboxId` or null = all). */
  const heldSyncNow: (string | null)[] = [];
  const state: MockState = {
    signedIn: options.signedIn ?? true, signOutCsrf: [],
    ai: { streams: [], choice: options.aiOn ? "byok" : null, key: options.aiOn ? "sk-ant-fake-valid-e2e-0001" : null, provider: "anthropic", endpoint: { baseUrl: null, modelFast: null, modelSmart: null }, puts: [], tests: [], urls: [], summaries: new Map() },
    announcements: { dismissed: new Set(options.dismissed ?? (options.showAnnouncements ? [] : ANNOUNCEMENTS.map((x) => x.id))), reads: 0, puts: [] },
    nudges: { days: 3, puts: [], reads: [] },
    autoReply: { value: { enabled: false, startsAt: null, endsAt: null, subject: "", body: "", mailboxes: [], active: false }, puts: [] },
    push: { hideContent: false, off: new Set(), targets: [], subscribes: [], patches: [], tests: 0 }, meCalls: 0, email: fixtureMe.user.email ?? "",
    threads: new ThreadStore(Date.now()), listQueries: [], countQueries: [], viewActions: [], searchQueries: [], suggestQueries: [], folderQueries: [], folderWrites: [],
    mailboxes: new MailboxStore((options.mailboxes ?? ((b) => b))(fixtureMailboxes(Date.now()))), mailboxWrites: [], mailboxRemovals: [], signatureWrites: [], signaturePreviews: [], mailboxRemoveFails: options.mailboxRemoveFails ?? null, mailboxWriteError: options.mailboxWriteError ?? null, actions: [], messageActions: [], trashEmpties: [], imageLoads: [],
    drafts: new DraftStore(() => Date.now() + clock.skew, fixtureMe.mailboxes[0]!.id), draftWrites: [], forwards: [], unsubscribes: [], unsubscribeFails: 0, uploads: [], draftsFail: options.draftsFail ?? null, sends: [], cancels: [], sendLimited: options.sendRateLimited ?? null, loseNextSendResponse: false, sendFailures: [], holdDraftWrites: null,
    loseNextDraftResponse: options.loseNextDraftResponse ?? false,
    invitations: null as unknown as InvitationStore, responds: [],
    changes: [],
    change(entity, entityId) {
      this.changes.push({ seq: String(this.changes.length + 1), entity, entityId, op: "upsert", at: new Date().toISOString() });
      notice = true;
    },
    syncQueries: [],
    streamOpens: 0,
    syncNows: [],
    syncNowFails: options.syncNowFails ?? null,
    syncNowHeld: false,
    releaseSyncNow() {
      this.syncNowHeld = false;
      for (const id of heldSyncNow.splice(0)) this.mailboxes.syncNow(id ?? undefined);
    },
    get skew() {
      return clock.skew;
    },
    set skew(ms: number) {
      clock.skew = ms;
    },
  };
  // `domain=` as the api resolves it (ADR-049): the user's mailboxes in that domain; none there is 404.
  const domainOfBox = (id: string) => {
    const address = state.mailboxes.mailboxes.find((m) => m.id === id)?.address;
    return address === undefined ? undefined : domainOf(address);
  };
  state.threads.domainOf = domainOfBox;
  state.invitations = new InvitationStore(state.drafts);
  for (const [id, inv] of Object.entries(options.invitations ?? {})) state.invitations.invitations.set(id, inv);
  const knownScope = (mailboxId: string | null, domain: string | null) =>
    (!mailboxId || state.mailboxes.mailboxes.some((m) => m.id === mailboxId)) && (!domain || state.mailboxes.mailboxes.some((m) => domainOf(m.address) === domain.toLowerCase()));
  // Purged after 7 days paused (TASK-023-3): no threads left for it, as on the server.
  for (const m of state.mailboxes.list()) if (m.cachePurged) state.threads.removeMailbox(m.id);
  // Idempotency as the api (api.md §Idempotency): the same key replays the stored response.
  const replies = new Map<string, { status: number; json?: unknown }>();
  const sendReplies = new Map<string, unknown>();
  const password = options.password ?? "pravilno-geslo";
  let notice = false;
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
    const mailboxMatch = path.match(/^\/api\/v1\/mailboxes(?:\/([0-9a-f-]{36}))?$/);
    if (mailboxMatch && (req.method() === "POST" || req.method() === "PATCH")) {
      const body = req.postDataJSON() as Record<string, unknown>;
      state.mailboxWrites.push({ method: req.method(), id: mailboxMatch[1] ?? null, body, csrf: req.headers()["x-csrf-token"] ?? null, key: req.headers()["idempotency-key"] ?? null });
      const forced = state.mailboxWriteError;
      if (forced)
        return route.fulfill({
          status: forced.status,
          headers: forced.retryAfter ? { "retry-after": String(forced.retryAfter) } : {},
          json: { error: { code: forced.code, message: forced.code, requestId: "00000000-0000-4000-8000-000000000000", details: forced.details ?? [] } },
        });
      const r = req.method() === "POST" ? state.mailboxes.add(body as never) : state.mailboxes.update(mailboxMatch[1] ?? "", body);
      if ("status" in r) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      return route.fulfill({ status: req.method() === "POST" ? 201 : 200, json: r });
    }
    // "Preveri novo pošto" (TASK-071): answered at once; the "worker" checks the mailboxes now, or when released.
    if (path === "/api/v1/mailboxes/sync-now" && req.method() === "POST") {
      const body = (req.postDataJSON() ?? {}) as { mailboxId?: string };
      state.syncNows.push({ body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (state.syncNowFails) return error(route, state.syncNowFails, "internal");
      const r = state.mailboxes.syncNow(body.mailboxId);
      if ("status" in r) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      if (state.syncNowHeld) {
        state.mailboxes.unpend(r.mailboxIds);
        heldSyncNow.push(body.mailboxId ?? null);
      }
      return route.fulfill({ status: 202, json: r });
    }
    const primaryMatch = path.match(/^\/api\/v1\/mailboxes\/([0-9a-f-]{36})\/primary$/);
    if (primaryMatch && req.method() === "POST") {
      const body = req.postDataJSON() as { password?: string };
      state.mailboxWrites.push({ method: "POST", id: primaryMatch[1]!, body, csrf: req.headers()["x-csrf-token"] ?? null, key: req.headers()["idempotency-key"] ?? null });
      const forced = state.mailboxWriteError;
      if (forced) return route.fulfill({ status: forced.status, headers: forced.retryAfter ? { "retry-after": String(forced.retryAfter) } : {}, json: { error: { code: forced.code, message: forced.code, requestId: "00000000-0000-4000-8000-000000000000", details: forced.details ?? [] } } });
      const r = state.mailboxes.makePrimary(primaryMatch[1]!, body.password ?? "");
      if ("status" in r) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      // GET /me follows the primary, as the api's does.
      state.email = r.address;
      return route.fulfill({ json: r });
    }
    if (path === "/api/v1/sync/events") {
      state.streamOpens++;
      if (!options.live) return route.fulfill({ status: 204 });
      const head = `c${state.changes.length}`;
      const body = `retry: 300\n\nevent: ready\ndata: ${JSON.stringify({ cursor: head })}\n\n${notice ? `event: changes\ndata: ${JSON.stringify({ seq: String(state.changes.length) })}\n\n` : ""}`;
      notice = false;
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-store" }, body });
    }
    if (path === "/api/v1/sync") {
      const cursor = new URL(req.url()).searchParams.get("cursor") ?? "c0";
      state.syncQueries.push(cursor);
      const after = Number(cursor.slice(1));
      const changes = state.changes.filter((c) => Number(c.seq) > after);
      return route.fulfill({ json: { changes, cursor: `c${changes.at(-1)?.seq ?? after}`, hasMore: false } });
    }
    if (mailboxMatch?.[1] && req.method() === "DELETE") {
      const id = mailboxMatch[1];
      state.mailboxRemovals.push({ id, csrf: req.headers()["x-csrf-token"] ?? null });
      if (state.mailboxRemoveFails) return error(route, state.mailboxRemoveFails, "internal");
      const r = state.mailboxes.remove(id);
      if (r !== true) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      state.threads.removeMailbox(id);
      return route.fulfill({ status: 204 });
    }
    const mailboxes = state.mailboxes.mailboxes;
    /** The caller's identities as GET /identities answers them (signatures set in this test included). */
    const identities = () => {
      const own = new Set(mailboxes.map((m) => m.id));
      return (options.identities ?? ((x) => x))(fixtureIdentities(Date.now(), mailboxes, state.mailboxes.signatures)).filter((i) => own.has(i.mailboxId));
    };
    const signatureMatch = path.match(/^\/api\/v1\/mailboxes\/([0-9a-f-]{36})\/signature(\/preview)?$/);
    if (signatureMatch) {
      const id = signatureMatch[1]!;
      let r;
      if (signatureMatch[2] && req.method() === "POST") {
        const body = req.postDataJSON() as { html: string; mode: "simple" | "html" };
        state.signaturePreviews.push({ id, body, csrf: req.headers()["x-csrf-token"] ?? null });
        r = state.mailboxes.previewSignature(id, body.html, body.mode, cleanSignature);
      } else if (req.method() === "PUT") {
        const body = req.postDataJSON() as Record<string, unknown>;
        state.signatureWrites.push({ id, body, csrf: req.headers()["x-csrf-token"] ?? null });
        if (state.mailboxWriteError) return error(route, state.mailboxWriteError.status, state.mailboxWriteError.code);
        r = state.mailboxes.setSignature(id, body as never, cleanSignature);
      } else r = state.mailboxes.signature(id);
      if ("status" in r && "code" in r) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      return route.fulfill({ json: r });
    }
    if (path === "/api/v1/mailboxes") return route.fulfill({ json: { items: state.mailboxes.list() } });
    // Folder management (TASK-067): the fixture store validates as the api does; a fixture error is the api's error body.
    const folderMatch = path.match(/^\/api\/v1\/folders(?:\/([^/]+))?$/);
    if (folderMatch && req.method() !== "GET") {
      const id = folderMatch[1] ? decodeURIComponent(folderMatch[1]) : null;
      const body = req.method() === "DELETE" ? null : (req.postDataJSON() as { mailboxId?: string; name?: string; parentId?: string | null });
      state.folderWrites.push({ method: req.method(), id, body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.folderUnavailable) return error(route, 503, "unavailable");
      const r =
        req.method() === "POST" ? state.threads.createFolder({ mailboxId: body!.mailboxId!, name: body!.name ?? "", parentId: body!.parentId ?? null }) : req.method() === "PATCH" && id ? state.threads.renameFolder(id, body!.name ?? "") : id ? state.threads.deleteFolder(id) : null;
      if (r === null) return error(route, 404, "not_found");
      if (typeof r === "object" && "status" in r && "code" in r) return route.fulfill({ status: r.status, json: { error: { code: r.code, message: r.code, requestId: "00000000-0000-4000-8000-000000000000", details: r.details } } });
      return route.fulfill({ status: req.method() === "POST" ? 201 : 200, json: r === true ? { disabledRules: 0 } : r });
    }
    if (path === "/api/v1/folders") {
      const id = new URL(req.url()).searchParams.get("mailboxId");
      state.folderQueries.push(id);
      if (id && !mailboxes.some((m) => m.id === id)) return error(route, 404, "not_found");
      // A mailbox purged after 7 days paused has no folders left (TASK-023-3).
      const purged = new Set(mailboxes.filter((m) => m.cachePurged).map((m) => m.id));
      return route.fulfill({ json: { items: (id ? [id] : mailboxes.map((m) => m.id)).filter((m) => !purged.has(m)).flatMap((m) => fixtureFolders(m, state.threads)) } });
    }
    if (path === "/api/v1/views") {
      // Unread counts follow the store, as the real server's do; totals stay as in the fixtures (Trash's follows the store).
      const items = state.threads.viewCounts().map((v) => ({ ...v, unreadCount: v.view === "drafts" ? 0 : state.threads.list({ view: v.view, unread: true, limit: 1000 }).items.length }));
      return route.fulfill({ json: { items } });
    }
    // TASK-047: a draft-only conversation (a new message) goes with its draft once that is sent or discarded.
    if (path.startsWith("/api/v1/threads")) state.threads.dropDraftThreads((id) => state.drafts.get(id) !== "not_found");
    if (path === "/api/v1/threads" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      state.threads.wakeDue(Date.now());
      state.listQueries.push(q);
      if (!knownScope(q.get("mailboxId"), q.get("domain"))) return error(route, 404, "not_found");
      if (options.noThreads) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (options.failNextPages && q.get("cursor")) return error(route, 503, "unavailable");
      const page = state.threads.list({
        view: q.get("view") as never,
        mailboxId: q.get("mailboxId") ?? undefined,
        domain: q.get("domain") ?? undefined,
        unread: q.get("unread") === "true",
        folderId: q.get("folderId") ?? undefined,
        cursor: q.get("cursor"),
        limit: Number(q.get("limit") ?? 50),
      });
      return route.fulfill({ json: page });
    }
    if (path.startsWith("/api/v1/ai/")) {
      const a = state.ai;
      a.urls.push(req.url());
      const managed = options.aiManaged;
      const OPENAI_BASE = "https://api.openai.com/v1";
      const aiLabel = (key: string, provider = a.provider, baseUrl = a.endpoint.baseUrl) => {
        if (provider === "anthropic") return `Anthropic ••••${key.slice(-4)}`;
        const host = new URL(baseUrl ?? OPENAI_BASE).hostname;
        return `${host === "api.openai.com" ? "OpenAI" : host} ••••${key.slice(-4)}`;
      };
      const validKey = (key: string) => /^sk-(ant|proj)-fake-valid-/.test(key);
      const settings = () => {
        const mode = a.choice ?? "off";
        const reason = mode === "off" ? "off" : mode === "byok" && !a.key ? "no_key" : null;
        return {
        mode, choice: a.choice, ready: reason === null, reason, provider: a.provider,
        key: a.key ? { label: aiLabel(a.key), source: "user" } : null,
        endpoint: a.provider === "openai" ? { ...a.endpoint } : null,
        openaiDefaults: { baseUrl: OPENAI_BASE, modelFast: "gpt-5.6-luna", modelSmart: "gpt-5.6-terra" },
        managedAllowed: !!managed, managedAvailable: !!managed,
        usage: { periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z", byokTokens: 0, managedTokens: managed?.used ?? 0, managedQuota: managed?.quota ?? null },
        };
      };
      const csrf = req.headers()["x-csrf-token"] ?? null;
      if (path === "/api/v1/ai/settings" && req.method() === "GET") return route.fulfill({ json: settings(), headers: { "cache-control": "no-store" } });
      if (path === "/api/v1/ai/summary" && req.method() === "GET") {
        const threadId = new URL(req.url()).searchParams.get("threadId") ?? "";
        return route.fulfill({ json: { summary: a.summaries.get(threadId) ?? null }, headers: { "cache-control": "no-store" } });
      }
      if (req.method() !== "GET" && csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
      const feature = path.slice("/api/v1/ai/".length);
      if (req.method() === "POST" && feature === "assistant") {
        // TASK-029: one assistant turn with tool steps, as the api streams it (synthetic fixture text only).
        const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
        a.streams.push({ feature, body });
        if (a.choice !== "byok" || !a.key) return route.fulfill({ status: 403, json: { error: { code: "ai_off", message: "AI is off", requestId: "x", details: [{ field: "mode", issue: "off" }] } } });
        const failure = (options.aiStreamErrors ?? []).shift();
        if (failure && !failure.stream) return error(route, failure.status, failure.code);
        const events = (options.aiAssistant ?? defaultAssistantTurn)(body, state);
        const ev = ([event, data]: [string, unknown]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        const out = failure ? ev(["tool", { name: "search_mail", phase: "start" }]) + ev(["error", { code: failure.code, message: "x", requestId: "x" }]) : events.map(ev).join("");
        return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" }, body: `: ping\n\n${out}` });
      }
      if (req.method() === "POST" && (feature === "summarize" || feature === "draft-reply" || feature === "rewrite")) {
        // TASK-028: a streamed answer in a few `delta` events, as the api's SSE helper writes it.
        const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
        a.streams.push({ feature, body });
        if (a.choice !== "byok" || !a.key) return route.fulfill({ status: 403, json: { error: { code: "ai_off", message: "AI is off", requestId: "x", details: [{ field: "mode", issue: "off" }] } } });
        const failure = (options.aiStreamErrors ?? []).shift();
        if (failure && !failure.stream) return error(route, failure.status, failure.code);
        const defaults = {
          summarize: "- Ana predlaga sestanek v torek ob 9h.\n- Prosi za ponudbo do petka.\nOdprta vprašanja / naslednji koraki:\n- Potrdite termin.",
          "draft-reply": "Pozdravljeni,\n\nhvala za sporočilo. Torek ob 9h mi ustreza.\n\nLep pozdrav",
          rewrite: `PREOBLIKOVANO: ${String(body.text ?? "")}`,
        };
        const text = options.aiReplies?.[feature] ?? defaults[feature];
        const pieces = text.match(/[\s\S]{1,10}/g) ?? [];
        const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        if (feature === "summarize" && !failure) {
          // Stored as the api does before `done` (TASK-028b); the covered message is the fixture's newest.
          a.summaries.set(String(body.threadId), { text: text.trim(), createdAt: new Date().toISOString(), language: (body.locale as "sl" | "en" | undefined) ?? "sl", basedOnMessageId: "newest", omittedBlocks: options.aiOmitted ?? 0, newMessages: 0 });
        }
        const out = failure
          ? ev("delta", { text: pieces[0] ?? "" }) + ev("error", { code: failure.code, message: "x", requestId: "x" })
          : pieces.map((p) => ev("delta", { text: p })).join("") + ev("done", { stopReason: "end", inputTokens: 10, outputTokens: 5, model: "m", mode: "byok", omittedBlocks: feature === "summarize" ? (options.aiOmitted ?? 0) : 0, cut: false });
        return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" }, body: `: ping\n\n${out}` });
      }
      const queued = (options.aiErrors ?? []).shift();
      if (path === "/api/v1/ai/settings" && req.method() === "PUT") {
        const body = req.postDataJSON() as { mode?: "off" | "byok" | "managed" | null; apiKey?: string; removeKey?: boolean; provider?: "anthropic" | "openai"; baseUrl?: string | null; modelFast?: string | null; modelSmart?: string | null };
        a.puts.push({ body, url: req.url(), csrf });
        if (queued) return error(route, queued.status, queued.code);
        const invalid = (field: string, issue: string) => route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: field, requestId: "x", details: [{ field, issue }] } } });
        const provider = body.provider ?? a.provider;
        if (provider !== a.provider && a.key && body.apiKey === undefined && !body.removeKey) return invalid("apiKey", "required");
        const blank = (v: string | null | undefined) => (v === undefined ? undefined : v === null || !v.trim() ? null : v.trim().replace(/\/+$/, ""));
        const baseUrl = blank(body.baseUrl);
        // Synthetic SSRF answers: http is refused, `*.internal.test` is a private host.
        if (baseUrl && !baseUrl.startsWith("https://")) return invalid("baseUrl", "not_https");
        if (baseUrl && new URL(baseUrl).hostname.endsWith(".internal.test")) return invalid("baseUrl", "not_allowed");
        if (body.apiKey !== undefined) {
          if (!validKey(body.apiKey)) return error(route, 422, "ai_key_invalid");
          a.key = body.apiKey;
        }
        if (provider !== a.provider) a.endpoint = { baseUrl: null, modelFast: null, modelSmart: null };
        a.provider = provider;
        if (provider === "openai") {
          if (baseUrl !== undefined) a.endpoint.baseUrl = baseUrl === OPENAI_BASE ? null : baseUrl;
          const mf = blank(body.modelFast);
          const ms = blank(body.modelSmart);
          if (mf !== undefined) a.endpoint.modelFast = mf;
          if (ms !== undefined) a.endpoint.modelSmart = ms;
        }
        if (body.removeKey) {
          a.key = null;
          if (a.choice === "byok") a.choice = "off";
        }
        if (body.mode !== undefined) {
          if (body.mode === "byok" && !a.key) return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "mode", requestId: "x", details: [{ field: "mode", issue: "no_key" }] } } });
          a.choice = body.mode;
        }
        if ((a.choice ?? "off") === "off") a.summaries.clear(); // AI off deletes stored summaries (TASK-028b)
        return route.fulfill({ json: settings() });
      }
      if (path === "/api/v1/ai/test" && req.method() === "POST") {
        const body = (req.postDataJSON() ?? {}) as { apiKey?: string };
        a.tests.push({ body, url: req.url() });
        if (queued) return error(route, queued.status, queued.code);
        const key = body.apiKey ?? a.key;
        if (!key) return error(route, 409, "conflict");
        if (!validKey(key)) return error(route, 422, "ai_key_invalid");
        return route.fulfill({ json: { ok: true, label: aiLabel(key) } });
      }
    }
    if (path.startsWith("/api/v1/push/")) {
      const p = state.push;
      const settings = () => ({
        publicKey: options.pushKey === undefined ? MOCK_VAPID_KEY : options.pushKey,
        hideContent: p.hideContent,
        mailboxes: state.mailboxes.list().map((m) => ({ mailboxId: m.id, address: m.address, enabled: !p.off.has(m.id) })),
      });
      const csrf = req.headers()["x-csrf-token"] ?? null;
      if (req.method() !== "GET" && csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
      if (path === "/api/v1/push/settings" && req.method() === "GET") return route.fulfill({ json: settings() });
      if (path === "/api/v1/push/settings" && req.method() === "PATCH") {
        const body = req.postDataJSON() as { hideContent?: boolean; mailboxes?: { mailboxId: string; enabled: boolean }[] };
        p.patches.push(body);
        if (body.hideContent !== undefined) p.hideContent = body.hideContent;
        for (const m of body.mailboxes ?? []) p.off[m.enabled ? "delete" : "add"](m.mailboxId);
        return route.fulfill({ json: settings() });
      }
      if (path === "/api/v1/push/targets" && req.method() === "GET") return route.fulfill({ json: { items: p.targets } });
      if (path === "/api/v1/push/targets" && req.method() === "POST") {
        const body = req.postDataJSON() as { endpoint: string };
        p.subscribes.push({ endpoint: body.endpoint, csrf });
        const target = { id: crypto.randomUUID(), kind: "webpush" as const, label: "Chrome · Linux", createdAt: new Date().toISOString(), lastSuccessAt: null, failing: false, stale: false };
        p.targets.unshift(target);
        return route.fulfill({ status: 201, json: target });
      }
      const del = /^\/api\/v1\/push\/targets\/([^/]+)$/.exec(path);
      if (del && req.method() === "DELETE") {
        const i = p.targets.findIndex((x) => x.id === del[1]);
        if (i < 0) return error(route, 404, "not_found");
        p.targets.splice(i, 1);
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/v1/push/test" && req.method() === "POST") {
        if (p.targets.length === 0) return error(route, 409, "conflict");
        p.tests++;
        return route.fulfill({ status: 202, body: "" });
      }
    }
    // Announcements (TASK-052).
    if (path === "/api/v1/nudges" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      state.nudges.reads.push(q);
      if (!knownScope(q.get("mailboxId"), q.get("domain"))) return error(route, 404, "not_found");
      const items = state.nudges.days ? state.threads.nudges({ mailboxId: q.get("mailboxId") ?? undefined, domain: q.get("domain") ?? undefined }) : [];
      return route.fulfill({ json: { items } });
    }
    if (path === "/api/v1/auto-reply") {
      if (req.method() === "GET") return route.fulfill({ json: state.autoReply.value });
      const csrf = req.headers()["x-csrf-token"] ?? null;
      const body = req.postDataJSON() as AutoReplyInput;
      state.autoReply.puts.push({ body, csrf });
      if (csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
      if (body.enabled && !body.mailboxes.length) return error(route, 400, "validation_failed", [{ field: "mailboxes", issue: "required" }]);
      if (body.mailboxes.some((m) => m.body === null) && !body.body.trim()) return error(route, 400, "validation_failed", [{ field: "body", issue: "required" }]);
      const now = Date.now();
      const open = (!body.startsAt || Date.parse(body.startsAt) <= now) && (!body.endsAt || now < Date.parse(body.endsAt));
      state.autoReply.value = { ...body, active: body.enabled && body.mailboxes.length > 0 && open };
      return route.fulfill({ json: state.autoReply.value });
    }
    if (path === "/api/v1/nudges/settings") {
      if (req.method() === "GET") return route.fulfill({ json: { days: state.nudges.days } });
      if (req.method() === "PUT") {
        const csrf = req.headers()["x-csrf-token"] ?? null;
        const body = req.postDataJSON() as { days: number };
        state.nudges.puts.push({ path, body, csrf });
        if (csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
        if (![0, 2, 3, 5, 7].includes(body.days)) return error(route, 400, "validation_failed");
        state.nudges.days = body.days as NudgeDays;
        if (!body.days) state.threads.nudged.clear();
        return route.fulfill({ json: { days: state.nudges.days } });
      }
    }
    const nudgeDismissal = /^\/api\/v1\/nudges\/([0-9a-f-]{36})\/dismissal$/.exec(path);
    if (nudgeDismissal && req.method() === "PUT") {
      const csrf = req.headers()["x-csrf-token"] ?? null;
      state.nudges.puts.push({ path, body: null, csrf });
      if (csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
      return state.threads.dismissNudge(nudgeDismissal[1]!) ? route.fulfill({ status: 204, body: "" }) : error(route, 404, "not_found");
    }
    if (path === "/api/v1/announcements/dismissed" && req.method() === "GET") {
      state.announcements.reads++;
      if (options.announcementsDelayMs) await new Promise((r) => setTimeout(r, options.announcementsDelayMs));
      if (options.announcementsFail) return error(route, 500, "internal_error");
      return route.fulfill({ json: { ids: [...state.announcements.dismissed] } });
    }
    const dismissal = /^\/api\/v1\/announcements\/([a-z0-9-]+)\/dismissal$/.exec(path);
    if (dismissal && req.method() === "PUT") {
      const csrf = req.headers()["x-csrf-token"] ?? null;
      if (csrf !== fixtureMe.csrfToken) return error(route, 403, "forbidden");
      state.announcements.puts.push({ id: dismissal[1]!, csrf });
      state.announcements.dismissed.add(dismissal[1]!);
      return route.fulfill({ status: 204, body: "" });
    }
    // Settings → Povezane aplikacije (TASK-042): none connected. Specs that need apps route this path themselves.
    if (path === "/api/v1/connected-apps" && req.method() === "GET") return route.fulfill({ json: { items: [], connectorUrl: "http://127.0.0.1:3100/api/mcp", sendEnabled: false } });
    // Rules and blocked senders (TASK-060): none unless a spec routes these paths itself.
    if ((path === "/api/v1/rules" || path === "/api/v1/blocked-senders") && req.method() === "GET") return route.fulfill({ json: { items: [] } });
    // Sends of connected apps waiting in their undo window (TASK-042c): none unless a spec routes this path itself.
    if (path === "/api/v1/connected-apps/sends" && req.method() === "GET") return route.fulfill({ json: { items: [] } });
    if (path === "/api/v1/contacts/suggest" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      const text = q.get("q") ?? "";
      const limit = Number(q.get("limit") ?? 8);
      state.suggestQueries.push({ q: text, limit, at: Date.now() });
      if (options.suggestFails) return error(route, 500, "internal_error");
      const delay = options.suggestDelayMs?.(text) ?? 0;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      return route.fulfill({ json: { items: matchContacts(options.contacts ?? fixtureContacts, text, limit) } });
    }
    if (path === "/api/v1/search" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      state.searchQueries.push(q);
      if (!knownScope(q.get("mailboxId"), q.get("domain"))) return error(route, 404, "not_found");
      const view = q.get("view") === "inbox" && q.get("unread") === "true" ? "unread" : ((q.get("view") ?? undefined) as View | undefined);
      const page = state.threads.search({ q: q.get("q") ?? "", mailboxId: q.get("mailboxId") ?? undefined, domain: q.get("domain") ?? undefined, view, folderId: q.get("folderId") ?? undefined, cursor: q.get("cursor"), limit: Number(q.get("limit") ?? 50) });
      return route.fulfill({ json: page });
    }
    // Attachment preview (TASK-053): the fixture PDF (ids 20000000-…) and image (30000000-…); specs route other ids.
    if (path.startsWith("/api/v1/attachments/") && path.endsWith("/preview")) {
      state.imageLoads.push(path);
      const lock = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'self'", "cache-control": "private, no-store" };
      if (path.startsWith("/api/v1/attachments/20000000")) return route.fulfill({ status: 200, contentType: "application/pdf", headers: lock, body: syntheticPdf("Ponudba (vzorec)") });
      if (path.startsWith("/api/v1/attachments/30000000")) return route.fulfill({ status: 200, contentType: "image/png", headers: lock, body: Buffer.from(PIXEL_PNG_BASE64, "base64") });
      return error(route, 404, "not_found");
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
      if (options.imageDelayMs) await new Promise((r) => setTimeout(r, options.imageDelayMs));
      return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(PIXEL_PNG_BASE64, "base64") });
    }
    const threadMatch = path.match(/^\/api\/v1\/threads\/([0-9a-f-]{36})$/);
    if (threadMatch && req.method() === "GET") {
      const detail = state.threads.detail(threadMatch[1]!);
      const extra = detail ? (options.extraAttachments?.(detail.id) ?? []) : [];
      const last = detail?.messages.at(-1);
      if (detail && last && extra.length) detail.messages[detail.messages.length - 1] = { ...last, attachments: [...last.attachments, ...extra] };
      return detail ? route.fulfill({ json: detail }) : error(route, 404, "not_found");
    }
    const bodyMatch = path.match(/^\/api\/v1\/messages\/([0-9a-f-]{36})\/body$/);
    if (bodyMatch) {
      const meta = state.threads.message(bodyMatch[1]!);
      if (!meta) return error(route, 404, "not_found");
      const images = new URL(req.url()).searchParams.get("images") === "shown" ? "shown" : "blocked";
      const body = fixtureBody(meta, images, new URL(req.url()).origin);
      const override = options.htmlOverride;
      if (override && body.html) body.html = typeof override === "string" ? override : override(images, new URL(req.url()).origin);
      if (options.textOverride !== undefined) Object.assign(body, { html: null, text: options.textOverride, remoteImages: 0 });
      return route.fulfill({ json: body });
    }
    if (path === "/api/v1/threads/count" && req.method() === "GET") {
      const q = new URL(req.url()).searchParams;
      state.countQueries.push(q);
      if (!knownScope(q.get("mailboxId"), q.get("domain"))) return error(route, 404, "not_found");
      return route.fulfill({ json: state.threads.count({ view: q.get("view") as never, mailboxId: q.get("mailboxId") ?? undefined, domain: q.get("domain") ?? undefined, unread: q.get("unread") === "true" }) });
    }
    if (path === "/api/v1/threads/actions/all" && req.method() === "POST") {
      const body = req.postDataJSON() as { action: "markRead" | "markUnread"; view: string; mailboxId?: string; domain?: string; unread?: boolean; before?: string };
      state.viewActions.push({ body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.actionsFail) return error(route, 500, "internal");
      if (!knownScope(body.mailboxId ?? null, body.domain ?? null)) return error(route, 404, "not_found");
      return route.fulfill({ json: state.threads.markAll(body.action, { view: body.view as never, mailboxId: body.mailboxId, domain: body.domain, unread: body.unread === true }) });
    }
    if (path === "/api/v1/messages/actions" && req.method() === "POST") {
      const body = req.postDataJSON() as { messageIds: string[]; action: "star" | "unstar" };
      state.messageActions.push({ ...body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.actionsFail) return error(route, 500, "internal");
      try {
        return route.fulfill({ json: { items: state.threads.starMessages(body.messageIds, body.action === "star"), undo: null } });
      } catch {
        return error(route, 404, "not_found");
      }
    }
    if (path === "/api/v1/threads/actions" && req.method() === "POST") {
      const body = req.postDataJSON() as { threadIds: string[]; action: ThreadAction | "restore" | "snooze" | "unsnooze"; undoToken?: string; view?: string; messageIds?: string[]; until?: string };
      state.actions.push({ ...body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.actionsFail) return error(route, 500, "internal");
      // TASK-059: as the api, a wake time must be in the future.
      if (body.action === "snooze" || body.action === "unsnooze") {
        if (body.action === "snooze" && !(body.until && Date.parse(body.until) > Date.now()))
          return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "until", issue: "in_past" }] } } });
        try {
          return route.fulfill({ json: state.threads.snooze(body.threadIds, body.action === "snooze" ? body.until! : null, Date.now()) });
        } catch {
          return error(route, 404, "not_found");
        }
      }
      if ((body.action as string) === "move") {
        const r = state.threads.moveToFolder(body.threadIds, (body as { folderId?: string }).folderId ?? "", Date.now());
        return "status" in r && "code" in r ? error(route, r.status, r.code) : route.fulfill({ json: r });
      }
      if (body.action === "restore") {
        const items = state.threads.restore(body.undoToken ?? "");
        return items === "not_found" ? error(route, 404, "not_found") : route.fulfill({ json: { items, undo: null } });
      }
      // TASK-018h: as the api, a move taken in Drafts is refused (deleting there is `discardDrafts`).
      if (body.view === "drafts" && MOVES[body.action])
        return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "action", issue: "not_in_drafts" }] } } });
      if (options.trashRefused && body.action === "trash")
        return route.fulfill({ status: 409, json: { error: { code: "conflict", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "action", issue: "trash_folder_not_created" }] } } });
      if (options.movesNotSupported && MOVES[body.action])
        return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "action", issue: "not_supported" }] } } });
      try {
        return route.fulfill({ json: state.threads.perform(body.threadIds, body.action, Date.now(), body.messageIds) });
      } catch {
        return error(route, 404, "not_found");
      }
    }
    if (path === "/api/v1/views/trash/empty" && req.method() === "POST") {
      const body = (req.postDataJSON() ?? {}) as { mailboxId?: string; domain?: string };
      state.trashEmpties.push({ body, csrf: req.headers()["x-csrf-token"] ?? null });
      if (options.actionsFail) return error(route, 500, "internal");
      if (!knownScope(body.mailboxId ?? null, body.domain ?? null)) return error(route, 404, "not_found");
      return route.fulfill({ json: state.threads.emptyTrash(body) });
    }
    if (path === "/api/v1/identities") return route.fulfill({ json: { items: identities() } });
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
      if (method === "DELETE" && id) {
        const r = state.drafts.remove(id);
        return r === "sending" ? conflict(route, r) : r ? route.fulfill({ status: 204 }) : error(route, 404, "not_found");
      }
      if (state.draftsFail) return error(route, state.draftsFail, state.draftsFail === 400 ? "validation_failed" : "internal");
      if (state.holdDraftWrites) await state.holdDraftWrites;
      const seen = key ? replies.get(key) : undefined;
      if (seen) return seen.json ? route.fulfill({ status: seen.status, json: seen.json }) : error(route, seen.status, seen.status === 409 ? "conflict" : "not_found");
      let reply: { status: number; json?: unknown } = { status: 404 };
      if (method === "POST" && !id) reply = { status: 201, json: state.drafts.create(body!) };
      if (method === "PUT" && id) {
        const r = state.drafts.update(id, body as DraftInput & { version: number });
        if (r === "sending" || r === "sent") return conflict(route, r);
        reply = r === "not_found" ? { status: 404 } : r === "conflict" ? { status: 409 } : { status: 200, json: r };
      }
      if (key) replies.set(key, reply);
      if (state.loseNextDraftResponse) {
        state.loseNextDraftResponse = false;
        return error(route, 502, "unavailable");
      }
      return reply.json ? route.fulfill({ status: reply.status, json: reply.json }) : error(route, reply.status, reply.status === 409 ? "conflict" : "not_found");
    }
    const inviteMatch = path.match(/^\/api\/v1\/messages\/([0-9a-f-]{36})\/invitation(\/respond)?$/);
    if (inviteMatch && !inviteMatch[2] && req.method() === "GET") {
      const r = state.invitations.get(inviteMatch[1]!);
      return r === "not_found" ? route.fulfill({ status: 404, json: { error: { code: "not_found", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "invitation", issue: "none" }] } } }) : route.fulfill({ json: r });
    }
    if (inviteMatch?.[2] && req.method() === "POST") {
      const body = req.postDataJSON() as { partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED"; undoSeconds: number };
      state.responds.push({ messageId: inviteMatch[1]!, body, key: req.headers()["idempotency-key"] ?? null });
      const r = state.invitations.respond(inviteMatch[1]!, body.partstat, body.undoSeconds);
      if (r === "not_found") return error(route, 404, "not_found");
      if (r === "not_invited") return conflict(route, r);
      return route.fulfill({ status: 201, headers: { date: new Date(Date.now() + clock.skew).toUTCString() }, json: r });
    }
    const unsubscribeMatch = path.match(/^\/api\/v1\/messages\/([0-9a-f-]{36})\/unsubscribe$/);
    if (unsubscribeMatch && req.method() === "POST") {
      state.unsubscribes.push({ messageId: unsubscribeMatch[1]!, csrf: req.headers()["x-csrf-token"] ?? null });
      if (state.unsubscribeFails > 0) {
        state.unsubscribeFails--;
        return error(route, 502, "unsubscribe_failed");
      }
      const r = state.threads.unsubscribe(unsubscribeMatch[1]!);
      if (r === "none") return error(route, 409, "conflict");
      if (!r) return error(route, 404, "not_found");
      return route.fulfill({ json: r });
    }
    const forwardMatch = path.match(/^\/api\/v1\/messages\/([0-9a-f-]{36})\/forward$/);
    if (forwardMatch && req.method() === "POST") {
      const key = req.headers()["idempotency-key"] ?? null;
      state.forwards.push({ messageId: forwardMatch[1]!, body: req.postDataJSON() as Record<string, unknown>, csrf: req.headers()["x-csrf-token"] ?? null, key });
      const meta = state.threads.message(forwardMatch[1]!);
      const detail = meta ? state.threads.detail(meta.threadId) : null;
      if (!meta || !detail) return error(route, 404, "not_found");
      // As the api (TASK-041): the forward starts with the mailbox's signature when it goes on replies and forwards.
      const identity = identities().find((i) => i.mailboxId === detail.mailboxId);
      const draft = state.drafts.forward(meta, fixtureBody(meta, "blocked"), detail.subject, detail.mailboxId, identity?.signatureOnReply ? identity.signatureHtml : null, identity?.signatureMode);
      return route.fulfill({ status: 201, json: draft });
    }
    const sendMatch = path.match(/^\/api\/v1\/drafts\/([0-9a-f-]{36})\/send$/);
    if (sendMatch && req.method() === "POST") {
      const body = req.postDataJSON() as { undoSeconds?: unknown; sendAt?: unknown };
      const key = req.headers()["idempotency-key"] ?? null;
      state.sends.push({ draftId: sendMatch[1]!, body, csrf: req.headers()["x-csrf-token"] ?? null, key });
      const seen = key ? sendReplies.get(key) : undefined;
      const date = { date: new Date(Date.now() + clock.skew).toUTCString() };
      const failure = state.sendFailures.shift();
      if (failure && !failure.applied) {
        if (failure.fail === "network") return route.abort("connectionreset");
        if (failure.code) return route.fulfill({ status: failure.fail, json: { error: { code: failure.code, message: failure.code, requestId: "00000000-0000-4000-8000-000000000000", ...(failure.issue ? { details: [{ field: "id", issue: failure.issue }] } : {}) } } });
        return error(route, failure.fail, "unavailable");
      }
      if (seen) return route.fulfill({ status: 201, headers: { ...date, "idempotent-replayed": "true" }, json: seen });
      if (state.sendLimited !== null)
        return route.fulfill({ status: 429, headers: { "retry-after": String(state.sendLimited) }, json: { error: { code: "rate_limited", message: "rate_limited", requestId: "00000000-0000-4000-8000-000000000000" } } });
      const undo = body.undoSeconds;
      // Exactly one of them (TASK-065): an undo window or a chosen time.
      if (typeof body.sendAt === "string" ? undo !== undefined : typeof undo !== "number" || !Number.isInteger(undo) || undo < 0 || undo > 30) return error(route, 400, "validation_failed");
      const r = state.drafts.send(sendMatch[1]!, typeof body.sendAt === "string" ? { sendAt: body.sendAt } : { undoSeconds: undo as number });
      if (r === "past" || r === "too_far") return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "sendAt", issue: r }] } } });
      if (r === "not_found") return error(route, 404, "not_found");
      if (r === "required") return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "to", issue: "required" }] } } });
      if (r === "sending" || r === "sent") return conflict(route, r);
      if (r === "attachments_pending" || r === "attachments_failed" || r === "attachments_too_large") {
        const pendingCopies = r === "attachments_pending";
        return route.fulfill({ status: pendingCopies ? 409 : 400, json: { error: { code: pendingCopies ? "conflict" : "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "attachmentIds", issue: pendingCopies ? "pending" : r === "attachments_failed" ? "failed" : "too_large" }] } } });
      }
      if (key) sendReplies.set(key, r);
      if (state.loseNextSendResponse) {
        state.loseNextSendResponse = false;
        return error(route, 502, "unavailable");
      }
      if (failure?.applied) return failure.fail === "network" ? route.abort("connectionreset") : error(route, failure.fail as number, "unavailable");
      return route.fulfill({ status: 201, headers: date, json: r });
    }
    // Načrtovano (TASK-065): the list, a new time, send now.
    if (path === "/api/v1/outbox" && req.method() === "GET") return route.fulfill({ json: { items: state.drafts.scheduledList() } });
    const outboxChange = path.match(/^\/api\/v1\/outbox\/([0-9a-f-]{36})(\/send-now)?$/);
    if (outboxChange && (req.method() === "PATCH" || (req.method() === "POST" && outboxChange[2]))) {
      const r = state.drafts.reschedule(outboxChange[1]!, outboxChange[2] ? "now" : String((req.postDataJSON() as { sendAt?: unknown }).sendAt));
      if (r === "not_found") return error(route, 404, "not_found");
      if (r === "past" || r === "too_far") return route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "sendAt", issue: r }] } } });
      return typeof r === "string" ? conflict(route, r) : route.fulfill({ json: r });
    }
    const outboxMatch = path.match(/^\/api\/v1\/outbox\/([0-9a-f-]{36})$/);
    if (outboxMatch) {
      if (req.method() === "GET") {
        const row = state.drafts.outboxRow(outboxMatch[1]!);
        return row === "not_found" ? error(route, 404, "not_found") : route.fulfill({ json: row });
      }
      if (req.method() === "DELETE") {
        state.cancels.push(outboxMatch[1]!);
        if (options.cancelConflict) return conflict(route, options.cancelConflict);
        const r = state.drafts.cancel(outboxMatch[1]!);
        if (r === "not_found") return error(route, 404, "not_found");
        return r === true ? route.fulfill({ status: 204 }) : conflict(route, r);
      }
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

/** A minimal one-page PDF with one line of Helvetica text, made here (no real document in fixtures). */
export function syntheticPdf(text: string): Buffer {
  const line = text.replace(/[()\\]/g, "");
  const stream = `BT /F1 28 Tf 60 700 Td (${line}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
