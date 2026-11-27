import type { components } from "@dt-mail/api-client";
import type { Page, ThreadAction, ThreadQuery, ThreadSummary } from "./threads";

/** The shell talks to /api/v1 only through `MailApi` (ADR-013); types come from the generated client. */
export const views = ["inbox", "starred", "sent", "drafts", "archive", "junk", "trash"] as const;
export type View = (typeof views)[number];

export function isView(value: unknown): value is View {
  return typeof value === "string" && (views as readonly string[]).includes(value);
}

type Schemas = components["schemas"];
export type Me = Schemas["MeDto"];
export type Mailbox = Schemas["MailboxDto"];
export type ViewCount = Schemas["ViewDto"];
export type SignInResult = Schemas["SignInResponseDto"];
export type ThreadDetail = Schemas["ThreadDetailDto"];
export type MessageMeta = Schemas["MessageMetaDto"];
export type MessageBody = Schemas["MessageBodyDto"];
export type AttachmentMeta = Schemas["AttachmentMetaDto"];

/** A failed /api/v1 call: HTTP status and the error code (`unauthenticated`, `rate_limited`, …). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`api ${status} ${code}`);
    this.name = "ApiError";
  }
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export interface MailApi {
  me(): Promise<Me>;
  mailboxes(): Promise<Mailbox[]>;
  viewCounts(): Promise<ViewCount[]>;
  signIn(email: string, password: string): Promise<SignInResult>;
  signOut(): Promise<void>;
  threads(query: ThreadQuery): Promise<Page<ThreadSummary>>;
  threadAction(threadIds: string[], action: ThreadAction): Promise<ThreadSummary[]>;
  thread(id: string): Promise<ThreadDetail>;
  messageBody(id: string, images: "blocked" | "shown"): Promise<MessageBody>;
}
