import type { components } from "@dt-mail/api-client";
import type { Page, SearchQuery, ThreadAction, ThreadQuery, ThreadSummary } from "./threads";

/**
 * The shell talks to /api/v1 only through `MailApi` (ADR-013); types come from the generated client.
 * The pages of the sidebar, in its order. All are API views except `unread`: the Inbox's unread threads
 * (`view=inbox&unread=true`, ADR-041), which counts with the Inbox.
 */
export const views = ["inbox", "unread", "starred", "snoozed", "sent", "drafts", "archive", "junk", "trash"] as const;
/**
 * A page of the list: one of the sidebar's views, or `folder`, one user folder (TASK-067, `/mail/folder?folder=`), which
 * is not in the views list (its name is the folder's).
 */
export type View = (typeof views)[number] | "folder";
/** The views the api knows (`GET /threads?view=`, `GET /views`). */
export type ApiView = Exclude<View, "unread">;
/** The api view a page's counts come from: Unread shows the Inbox's unread count. */
export const countView = (view: View): ApiView => (view === "unread" ? "inbox" : view);

export function isView(value: unknown): value is View {
  return typeof value === "string" && (views as readonly string[]).includes(value);
}

type Schemas = components["schemas"];
export type Me = Schemas["MeDto"];
export type Mailbox = Schemas["MailboxDto"];
/** "Preveri novo pošto" (TASK-071). */
export type SyncNow = Schemas["SyncNowDto"];
export type ViewCount = Schemas["ViewDto"];
export type Folder = Schemas["FolderDto"];
/** Folder management (TASK-067). */
export type CreateFolderInput = Schemas["CreateFolderDto"];
export type DeletedFolder = Schemas["DeletedFolderDto"];
export type AiSettings = Schemas["AiSettingsDto"];
/** A reply reminder (TASK-064): the user's own message nobody answered, with its conversation. */
export type Nudge = Schemas["NudgeDto"];
/** Days without an answer before a reminder; 0 = off. */
export type NudgeDays = Schemas["NudgeSettingsDto"]["days"];
export type AutoReply = Schemas["AutoReplyDto"];
export type AutoReplyInput = Schemas["AutoReplyInputDto"];
export type AiSettingsInput = Schemas["UpdateAiSettingsDto"];
export type AiTestResult = Schemas["AiTestResultDto"];
/** A thread's stored AI summary (TASK-028b); `newMessages` > 0 = newer mail than it covered. */
export type StoredSummary = Schemas["StoredSummaryDto"];
/** The streamed AI features (TASK-028): path under `/api/v1/ai/` and its body. */
export type AiAssistRequest =
  | { feature: "summarize"; body: Schemas["SummarizeDto"] }
  | { feature: "draft-reply"; body: Schemas["DraftReplyDto"] }
  | { feature: "rewrite"; body: Schemas["RewriteDto"] };
export type RewriteAction = Schemas["RewriteDto"]["action"];
export type TranslateLanguage = NonNullable<Schemas["RewriteDto"]["targetLanguage"]>;
/** The end of a streamed answer: why it stopped, and what the context cap left out (oldest messages first, ADR-061). */
export interface AiStreamDone {
  stopReason: string;
  omittedBlocks: number;
  cut: boolean;
}
/** The assistant (TASK-029, ADR-062): one turn over the conversation the client keeps; scope as for the thread list. */
export type AssistantRequest = Schemas["AssistantDto"];
/** Actions the assistant may propose; the user confirms each in the panel. `move` needs `folderId`. */
export type ProposalAction = ThreadAction | "move";
/** What one assistant turn streams besides its text. */
export type AssistantEvent =
  | { type: "tool"; name: string; phase: "start" | "end"; ok?: boolean }
  | { type: "source"; threadId: string; mailboxId: string; subject: string | null; from: string | null; date: string | null }
  | { type: "draft"; draftId: string; mailboxId: string; replyToMessageId: string | null; to: string[]; subject: string; excerpt: string; newRecipients: string[] }
  | { type: "proposal"; id: string; action: ProposalAction; threadIds: string[]; threads: { threadId: string; subject: string | null; from: string | null }[]; folderId: string | null; folderName: string | null };
export interface AssistantDone {
  stopReason: string;
  /** Why the turn ended early: too many steps, tokens or input (ADR-062); null when it finished. */
  limit: "steps" | "tokens" | "input" | null;
}
export type PushSettings = Schemas["PushSettingsDto"];
export type PushSettingsInput = Schemas["UpdatePushSettingsDto"];
export type PushTarget = Schemas["PushTargetDto"];
/** An AI client asking for access (TASK-042, consent page) and a granted one ("Povezane aplikacije"). */
export type OauthRequest = Schemas["OauthRequestDto"];
export type ConnectedApp = Schemas["ConnectedAppDto"];
export type ConnectedApps = Schemas["ConnectedAppListDto"];
export type AppSend = Schemas["AppSendDto"];
/** Rules and blocked senders (TASK-060, ADR-079). */
export type Rule = Schemas["RuleDto"];
export type RuleInput = Schemas["RuleInputDto"];
export type CreatedRule = Schemas["CreatedRuleDto"];
export type BlockedSender = Schemas["BlockedSenderDto"];
export type PushSubscriptionInput = Schemas["SubscribeDto"];
export type AddMailboxInput = Schemas["AddMailboxDto"];
export type ManualServer = Schemas["ManualServerDto"];
export type UpdateMailboxInput = Schemas["UpdateMailboxDto"];
export type SignInResult = Schemas["SignInResponseDto"];
export type ThreadDetail = Schemas["ThreadDetailDto"];
export type MessageMeta = Schemas["MessageMetaDto"];
/** List-Unsubscribe of a received message (TASK-061). */
export type Unsubscribe = Schemas["UnsubscribeDto"];
export type UnsubscribeMethod = Schemas["UnsubscribeDto"]["method"];
export type UnsubscribeResult = Schemas["UnsubscribeResultDto"];
export type MessageBody = Schemas["MessageBodyDto"];
export type AttachmentMeta = Schemas["AttachmentMetaDto"];
/** A meeting invitation read from a message's calendar part (TASK-063). */
export type Invitation = Schemas["InvitationDto"];
export type InvitationTime = Schemas["InvitationTimeDto"];
export type InvitationRecurrence = Schemas["RecurrenceDto"];
/** The answers the user can send: Accept, Tentative, Decline. */
export type ReplyPartstat = Schemas["RespondDto"]["partstat"];
export type RespondResult = Schemas["RespondResultDto"];
export type Identity = Schemas["IdentityDto"];
/** A mailbox's signature and when the composer inserts it (TASK-041). */
export type Signature = Schemas["SignatureDto"];
export type SignatureInput = Schemas["PutSignatureDto"];
/** How a signature is written (TASK-041b): the simple editor or pasted HTML code. */
export type SignatureMode = Signature["mode"];
/** What `PUT` would store, with what the HTML cleaning removed (TASK-041b). */
export type SignaturePreview = Schemas["SignaturePreviewDto"];
export type Draft = Schemas["DraftDto"];
export type DraftInput = Schemas["DraftInputDto"];
export type Upload = Schemas["UploadDto"];
/** An attachment of a draft: an upload, or a forwarded attachment being copied (`state`, TASK-018d). */
export type DraftAttachment = Schemas["DraftAttachmentDto"];
export type SendResult = Schemas["SendResultDto"];
export type Outbox = Schemas["OutboxDto"];
/** A row of Načrtovano (TASK-065). */
export type ScheduledSend = Schemas["ScheduledSendDto"];
/** When a send goes: after the undo window, or at a time the user chose (a scheduled send, TASK-065). */
export type SendWhen = { undoSeconds: number } | { sendAt: string };
export type Undo = Schemas["UndoDto"];
export type EmptyTrashResult = Schemas["EmptyTrashResponseDto"];
/** How many threads a view lists over all pages, and as of when (`GET /threads/count`, TASK-045). */
export type ThreadCount = Schemas["ThreadCountDto"];
/** What read/unread on a whole view changed (`POST /threads/actions/all`, TASK-045). */
export type ViewActionResult = Schemas["ViewActionResponseDto"];
/** The actions offered on a whole view (v1: read state only, ADR-069). */
export type ViewAction = Schemas["ViewActionBodyDto"]["action"];
export type Change = Schemas["ChangeDto"];
export type SyncPage = Schemas["SyncResponseDto"];

/** The part of the browser's EventSource the live sync uses (tests pass a fake). */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: { data?: string }) => void): void;
  close(): void;
}
/** Whose Trash "empty" takes: one mailbox, a domain group (ADR-049), or all (neither). */
export interface TrashScope {
  mailboxId?: string | undefined;
  domain?: string | undefined;
}

/** A thread action's answer: the threads after it and the server's undo token (null when nothing changed). */
export interface ActionResult {
  items: ThreadSummary[];
  undo: Undo | null;
}

/** A failed /api/v1 call: HTTP status and the error code (`unauthenticated`, `rate_limited`, …). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** `details` of a 400 (`[{ field, issue }]`), for field-level messages. */
    readonly details: { field: string; issue: string }[] = [],
    /** Seconds from a 429's `Retry-After` header (send limits), when the api gave one. */
    readonly retryAfter: number | null = null,
  ) {
    super(`api ${status} ${code}`);
    this.name = "ApiError";
  }
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** A recipient suggestion (`GET /contacts/suggest`, TASK-039). */
export interface ContactSuggestion {
  address: string;
  name: string | null;
}

export interface MailApi {
  me(): Promise<Me>;
  /** The caller's change records after `cursor` (`GET /sync`, TASK-017). */
  sync(cursor: string): Promise<SyncPage>;
  /** The change event stream (`GET /sync/events`); null when the api has none (the fake). */
  liveEvents(): EventSourceLike | null;
  mailboxes(): Promise<Mailbox[]>;
  /** Unified counts over all mailboxes. */
  viewCounts(): Promise<ViewCount[]>;
  /** One mailbox's folders with unread and total counts (per-mailbox view counts, TASK-033). */
  folders(mailboxId: string): Promise<Folder[]>;
  /** A user folder on the IMAP server (TASK-067); `parentId`: inside a user folder of the same mailbox. */
  createFolder(input: CreateFolderInput): Promise<Folder>;
  renameFolder(id: string, name: string): Promise<Folder>;
  /** Only an empty user folder without subfolders; rules that moved mail into it are turned off. */
  deleteFolder(id: string): Promise<DeletedFolder>;
  /**
   * Adds a mailbox (TASK-007b): 201 with `syncState: "syncing"`. 400 `server`/`unknown_server` → resend with `manual`;
   * `password`/`invalid_credentials` (generic, no account oracle); 409 `email`/`already_added`; 429 with `retryAfter`;
   * 503 `server`/`dns`, `imap|smtp`/`unreachable|tls`.
   */
  addMailbox(input: AddMailboxInput, idempotencyKey?: string): Promise<Mailbox>;
  /** New password (checked against the server, resumes a paused mailbox) or display name; same errors as above. */
  updateMailbox(id: string, input: UpdateMailboxInput): Promise<Mailbox>;
  /**
   * Removes a further mailbox from the account (TASK-023-2): 204, gone from every endpoint at once; the server's mail is
   * untouched. 409 `id`/`primary_mailbox` for the sign-in mailbox; 404 when unknown or already removed. Adding the
   * address again answers 409 `email`/`removing` while its data is purged (a few seconds).
   */
  removeMailbox(id: string): Promise<void>;
  /**
   * Asks the worker to check the caller's mailboxes (or one) on the server now (TASK-071, ADR-086): 202 with the server's
   * `requestedAt` and the mailboxes asked; a mailbox has been checked once its `lastSyncedAt` is at or after it. Within
   * 10 s of the last request the earlier answer comes back (`coalesced`). 404 for a mailbox that is not the caller's.
   */
  syncNow(mailboxId?: string): Promise<SyncNow>;
  /**
   * Makes a further mailbox the account's primary address (TASK-036), confirmed with its current password. The old
   * primary keeps signing in to this account. 400 `password`/`invalid_credentials`; 409 `id`/`already_primary`,
   * `not_sign_in_server`, `sign_in_taken` (another account signs in with it); 404; 429; 503.
   */
  makePrimary(id: string, password: string): Promise<Mailbox>;
  /** The mailbox's signature (TASK-041); 404 for a mailbox that is not the caller's. */
  signature(mailboxId: string): Promise<Signature>;
  /**
   * Sets it: the api cleans the HTML by the rules of its mode and answers the stored version; 400 `html`/`too_large`
   * over 10 240 (simple) or 32 768 (HTML) bytes.
   */
  setSignature(mailboxId: string, input: SignatureInput): Promise<Signature>;
  /** What `setSignature` would store for this HTML and mode, without storing it (TASK-041b, the settings preview). */
  previewSignature(mailboxId: string, html: string, mode: SignatureMode): Promise<SignaturePreview>;
  signIn(email: string, password: string): Promise<SignInResult>;
  signOut(): Promise<void>;
  threads(query: ThreadQuery): Promise<Page<ThreadSummary>>;
  /** Threads matching a search (`GET /search`, TASK-020), in the list's order; the same summaries and cursor. */
  search(query: SearchQuery): Promise<Page<ThreadSummary>>;
  /** Addresses the user sent to or got mail from that match what is typed in a recipient field (`GET /contacts/suggest`, TASK-039), best first. */
  suggestContacts(q: string, limit?: number): Promise<ContactSuggestion[]>;
  /** `view`: the api view the action was taken in (TASK-018h: in Drafts the api refuses moves). */
  threadAction(threadIds: string[], action: ThreadAction, view?: ApiView, /** `markRead` only: just these messages of the threads (TASK-058). */ messageIds?: string[]): Promise<ActionResult>;
  /** Star or unstar single messages (TASK-082, `POST /messages/actions`): the messages after it. */
  starMessages(messageIds: string[], star: boolean): Promise<MessageMeta[]>;
  /**
   * Snooze (TASK-059): `until` (an absolute ISO instant, computed in the user's time zone) hides the threads from the
   * Inbox until then; null unsnoozes them (back in the Inbox now). Undo by the token. 400 `until`/`in_past`|`too_far`.
   */
  snoozeThreads(threadIds: string[], until: string | null): Promise<ActionResult>;
  /** Moves threads to a folder of their mailbox (`move`, a proposal of the assistant, TASK-029); undo by the token. */
  moveThreads(threadIds: string[], folderId: string): Promise<ActionResult>;
  /** How many threads the list of `query` has over all its pages (cursor and limit are ignored), with the server's time. */
  threadCount(query: ThreadQuery): Promise<ThreadCount>;
  /**
   * Read or unread on every thread of a view (TASK-045): the list's filters instead of ids. `before`: the `asOf` of the
   * count the user saw; later mail is not touched. No undo; 404 for a scope that is not the caller's.
   */
  viewAction(action: ViewAction, query: ThreadQuery, before?: string): Promise<ViewActionResult>;
  /** Undo of an earlier action by its token (ADR-031): once, within 10 minutes; 404 when used or expired. */
  restoreThreads(undoToken: string): Promise<ThreadSummary[]>;
  /**
   * Empties Trash for good (TASK-023-1): one mailbox's (`mailboxId`), a domain group's (`domain`, ADR-049) or every
   * Trash of the caller (none given). No undo; 404 for a mailbox or domain that is not the caller's.
   */
  emptyTrash(scope?: TrashScope): Promise<EmptyTrashResult>;
  thread(id: string): Promise<ThreadDetail>;
  messageBody(id: string, images: "blocked" | "shown"): Promise<MessageBody>;
  /**
   * Same-origin URL of an attachment's preview (`GET /attachments/{id}/preview`, TASK-053): it loads with the session
   * cookie only, so it is not a shareable link. For `previewKind` pdf, image, audio and video.
   */
  attachmentPreviewUrl(id: string): string;
  /** The text of a `previewKind` text attachment as UTF-8, at most the first 1 MiB (`truncated`); 415/413 as ApiError. */
  attachmentPreviewText(id: string, signal?: AbortSignal): Promise<{ text: string; truncated: boolean }>;
  identities(): Promise<Identity[]>;
  draft(id: string): Promise<Draft>;
  /** `idempotencyKey`: resend a request whose outcome is unknown with the same key and body (the api replays it). */
  createDraft(input: DraftInput, idempotencyKey?: string): Promise<Draft>;
  /** 409 `conflict` when `version` is not the stored one (saved elsewhere meanwhile). */
  updateDraft(id: string, input: DraftInput & { version: number; dropForwarded?: boolean }, idempotencyKey?: string): Promise<Draft>;
  deleteDraft(id: string): Promise<void>;
  /**
   * Forward (TASK-018d): a new draft with the forwarded part and copies of the message's attachments (`pending` until
   * the worker fetched them). 404 for a message that is not the caller's; 409 `conflict` with issue `body_pending` while
   * its body is not downloaded yet. `timeZone`: for the date in the forwarded header.
   */
  forwardMessage(messageId: string, timeZone: string, idempotencyKey?: string): Promise<Draft>;
  /**
   * Unsubscribe from the list that sent the message (TASK-061), the way its `unsubscribe.method` says: the server POSTs
   * (one_click) or sends the mail (mailto); for `link` the client opened the page and this only records it. 502
   * `unsubscribe_failed` when the sender did not accept it, 429 `rate_limited`, 409 `conflict` when there is nothing.
   */
  unsubscribe(messageId: string): Promise<UnsubscribeResult>;
  upload(file: File): Promise<Upload>;
  /**
   * Schedules the draft's send after `undoSeconds` (TASK-019); the draft is frozen until then. 409 `conflict` with
   * issue `sending`/`sent`, 400 `to: required`, 429 `rate_limited` with `retryAfter`. `remainingMs`: time left until
   * `sendAt` by the server's clock (`Date` header), when known: a replayed answer can be past its window.
   */
  sendDraft(id: string, when: SendWhen, idempotencyKey?: string): Promise<SendResult & { remainingMs?: number }>;
  outbox(id: string): Promise<Outbox>;
  /** Načrtovano: scheduled sends waiting or being sent, and recent failures (TASK-065). */
  scheduledSends(): Promise<ScheduledSend[]>;
  /** A new time for a scheduled send still waiting; `"now"`: Pošlji zdaj. */
  rescheduleSend(id: string, sendAt: string | "now"): Promise<Outbox>;
  /** Undo a scheduled send; 409 `conflict` with issue `expired`, `sending`, `sent`, `failed` or `cancelled`. */
  cancelSend(id: string): Promise<void>;
  /** The message's meeting invitation (TASK-063); 404 when it has none the api can read (shown as a plain attachment). */
  invitation(messageId: string): Promise<Invitation>;
  /**
   * Answers an invitation (iMIP REPLY to the organizer) through the outbox: undo with `cancelSend(outboxId)`. 409
   * `conflict` when no answer is asked of the user; 429 as for a send. `remainingMs` as for `sendDraft`.
   */
  respondInvitation(messageId: string, partstat: ReplyPartstat, undoSeconds: number, idempotencyKey?: string): Promise<RespondResult & { remainingMs?: number }>;
  /** Announcements (TASK-052): ids of the ones this user closed (any device). */
  dismissedAnnouncements(): Promise<string[]>;
  /** Idempotent; the first closing time stays. 400 `validation_failed` for a bad id or after 200 of them. */
  dismissAnnouncement(id: string): Promise<void>;
  /** Reply reminders (TASK-064): conversations nobody answered, newest first; the same scope as the list (404 foreign). */
  nudges(scope: { mailboxId?: string | undefined; domain?: string | undefined }): Promise<Nudge[]>;
  /** Closes a reminder for good; 404 when it is not the caller's. */
  dismissNudge(id: string): Promise<void>;
  nudgeDays(): Promise<NudgeDays>;
  /** 0 turns reminders off (the ones shown go). */
  setNudgeDays(days: NudgeDays): Promise<NudgeDays>;
  /** Automatic reply (TASK-083): off and empty when never set. */
  autoReply(): Promise<AutoReply>;
  /** Replaces it; 400 `validation_failed` with field/issue (see the api). */
  setAutoReply(input: AutoReplyInput): Promise<AutoReply>;
  /** Web Push (TASK-022): server key (null = not set up), hide content, per-mailbox switches. */
  pushSettings(): Promise<PushSettings>;
  /** 404 for a mailbox that is not the caller's (nothing changes then). */
  updatePushSettings(input: PushSettingsInput): Promise<PushSettings>;
  /** The caller's devices with notifications on, newest first; never endpoints. */
  pushTargets(): Promise<PushTarget[]>;
  /** Subscribe or refresh this browser (`PushSubscription.toJSON()`); 400 `endpoint`/`not_allowed`, 429, 503 when not set up. */
  subscribePush(subscription: PushSubscriptionInput): Promise<PushTarget>;
  /** 404 when it is not the caller's or already gone. */
  removePushTarget(id: string): Promise<void>;
  /** A test notification to all the caller's devices; 409 without devices, 429 after 5 in 10 minutes. */
  testPush(): Promise<void>;
  /** AI settings (TASK-027): the caller's own mode, key label (never the key) and this month's usage. */
  aiSettings(): Promise<AiSettings>;
  /**
   * `apiKey` is checked with the provider, then stored sealed (422 `ai_key_invalid`, 429 `rate_limited`, 503). The key
   * travels only in this request's body and is never returned.
   */
  updateAiSettings(input: AiSettingsInput): Promise<AiSettings>;
  /** Check the stored key, or `apiKey` without storing it; 409 without a stored key. */
  testAiKey(apiKey?: string): Promise<AiTestResult>;
  /**
   * A streamed AI answer (TASK-028): `onText` gets each piece as it arrives; resolves with the end, rejects with an
   * `ApiError` (a refusal before the stream: `ai_off` 403, `ai_quota_exceeded` 429, `rate_limited`, `not_found`, …; a
   * failure during it: `ai_provider_error` …). `signal` stops it (the api meters what was used).
   */
  aiStream(request: AiAssistRequest, onText: (text: string) => void, signal?: AbortSignal): Promise<AiStreamDone>;
  /**
   * One assistant turn (TASK-029): text pieces to `onText`, tool steps, sources, drafts and proposals to `onEvent`;
   * resolves with the end, rejects like `aiStream` (plus 404 for a scope that is not the user's).
   */
  assistant(request: AssistantRequest, onText: (text: string) => void, onEvent: (e: AssistantEvent) => void, signal?: AbortSignal): Promise<AssistantDone>;
  /** The caller's stored summary of a thread (TASK-028b), null when there is none; reading costs no tokens. 404 foreign. */
  aiSummary(threadId: string): Promise<StoredSummary | null>;
  /** An authorization request for the consent page (TASK-042); 404 when unknown, expired or opened by another user. */
  oauthRequest(id: string): Promise<OauthRequest>;
  /** Approve (with the chosen scopes) or deny; resolves with where to send the browser. Single use (then 404). */
  decideOauthRequest(id: string, approve: boolean, scopes?: OauthRequest["scopes"]): Promise<string>;
  /** The caller's connected AI apps and the connector URL. */
  connectedApps(): Promise<ConnectedApps>;
  /** Revokes a connected app at once; 404 when it is not the caller's. */
  revokeConnectedApp(id: string): Promise<void>;
  /** Takes one permission (e.g. mail.send) from a connected app; removing mail.send cancels its waiting sends (ADR-076). */
  removeConnectedAppScope(id: string, scope: ConnectedApp["scopes"][number]): Promise<void>;
  /** The account switch "Dovoli povezanim aplikacijam pošiljanje"; off cancels waiting app sends. */
  setAppSendEnabled(enabled: boolean): Promise<void>;
  /** Sends connected apps asked for that are still in their undo window (cancel with `cancelSend`). */
  appSends(): Promise<AppSend[]>;
  /** The caller's rules in order (TASK-060). */
  rules(): Promise<Rule[]>;
  /** A new rule, last in the order; `applyToExisting` also queues the newest Inbox mail for it. 400 with field/issue. */
  createRule(input: RuleInput, applyToExisting?: boolean): Promise<CreatedRule>;
  /** Replaces a rule (its place stays); 404 when it is not the caller's. */
  updateRule(id: string, input: RuleInput): Promise<Rule>;
  deleteRule(id: string): Promise<void>;
  /** Every rule id once, in the new order. */
  reorderRules(ids: string[]): Promise<Rule[]>;
  /** Blocked senders, newest first. */
  blockedSenders(): Promise<BlockedSender[]>;
  /** Blocks the address (or its whole domain); idempotent. 400 `own_address` / `own_domain` / `invalid`. */
  blockSender(address: string, wholeDomain?: boolean): Promise<BlockedSender>;
  unblockSender(id: string): Promise<void>;
}

/** The `issue` of a 409 on a draft or outbox row (`details: [{ field: "id", issue }]`), if any. */
export function conflictIssue(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  return error.details.find((d) => d.field === "id")?.issue ?? null;
}
