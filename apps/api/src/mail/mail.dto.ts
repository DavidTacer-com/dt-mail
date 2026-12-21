import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from "class-validator";
import { CURSOR_MAX_LENGTH } from "../common/cursor.js";
import { PREVIEW_KINDS, type PreviewKind } from "../media/preview-type.js";
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from "../common/page.js";
import { UnsubscribeDto } from "../unsubscribe/unsubscribe.dto.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A domain as typed in an address: no space, `@` or `/` (ADR-049). */
export const DOMAIN = /^[^\s@/]+$/;

export const THREAD_VIEWS = ["inbox", "starred", "drafts", "sent", "archive", "trash", "junk", "snoozed", "folder"] as const;
export type ThreadView = (typeof THREAD_VIEWS)[number];
export const BODY_STATES = ["pending", "fetched", "failed"] as const;

export class ThreadListQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: THREAD_VIEWS,
    default: "inbox",
    description: "`folder` needs `folderId`. `inbox` leaves out snoozed threads; `snoozed` lists them, soonest wake first (TASK-059)",
  })
  @IsOptional()
  @IsIn(THREAD_VIEWS)
  view: ThreadView = "inbox";

  @ApiPropertyOptional({ type: String, format: "uuid", description: "One of the caller's mailboxes; omitted = all of them (unified)" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 253, description: "A domain group (ADR-049): the caller's mailboxes whose address is in this domain (after the last @, case-insensitive). 404 when the caller has none there; not with mailboxId" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  @Matches(DOMAIN)
  domain?: string;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Required for view=folder, not allowed otherwise" })
  @IsOptional()
  @Matches(UUID)
  folderId?: string;

  @ApiPropertyOptional({ type: Boolean, description: "true: only threads with unread mail (view=inbox + unread=true is the web's Unread view, served by a partial index); false: only fully read threads" })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value))
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({ type: "integer", minimum: 1, maximum: PAGE_LIMIT_MAX, default: PAGE_LIMIT_DEFAULT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGE_LIMIT_MAX)
  limit: number = PAGE_LIMIT_DEFAULT;

  @ApiPropertyOptional({ type: String, maxLength: CURSOR_MAX_LENGTH, description: "Opaque; nextCursor of the previous page" })
  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_MAX_LENGTH)
  cursor?: string;
}

export class IdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}

export class AddrDto {
  @ApiProperty({ type: String, nullable: true, description: "Display name; null when the header had none" }) name!: string | null;
  @ApiProperty({ type: String }) address!: string;
}

export class ParticipantDto extends AddrDto {
  @ApiProperty({ type: Boolean, description: "One of the caller's own mailbox addresses" }) isSelf!: boolean;
}

export class ThreadSummaryDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String, nullable: true, description: "Subject of the thread's first message" }) subject!: string | null;
  @ApiProperty({ type: String, nullable: true }) snippet!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) lastMessageAt!: string;
  @ApiProperty({ type: "integer" }) messageCount!: number;
  @ApiProperty({ type: "integer" }) unreadCount!: number;
  @ApiProperty({ type: "integer" }) draftCount!: number;
  @ApiProperty({ type: Boolean }) flagged!: boolean;
  @ApiProperty({ type: Boolean }) hasAttachments!: boolean;
  @ApiProperty({ type: () => [ParticipantDto], description: "Senders in thread order (first message first), deduplicated, at most 4" })
  participants!: ParticipantDto[];
  @ApiProperty({ type: [String], description: "Folders holding at least one of the thread's messages" }) folderIds!: string[];
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Snoozed until then (TASK-059): hidden from the Inbox, listed in view=snoozed; null = not snoozed" })
  snoozedUntil!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Back from snooze at this time (TASK-075): set only while it still explains the Inbox position (no newer mail since the wake, not snoozed again, still in the Inbox); null otherwise" })
  wokeAt!: string | null;
}

export class AttachmentMetaDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, nullable: true }) filename!: string | null;
  @ApiProperty({ type: String }) mime!: string;
  @ApiProperty({ type: "integer", description: "Encoded size on the server, bytes" }) size!: number;
  @ApiProperty({ type: Boolean, description: "An inline image referenced from the HTML by Content-ID" }) inline!: boolean;
  @ApiProperty({ type: String, nullable: true }) contentId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Signed download URL (1 h); null only when the signing key is not loaded" })
  downloadUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Signed inline URL (1 h) for types the content endpoint shows inline (raster images, audio, video); else null" })
  previewUrl!: string | null;
  @ApiProperty({
    type: String,
    enum: PREVIEW_KINDS,
    nullable: true,
    description: "What `GET /attachments/{id}/preview` should show (declared type, within the kind's size cap); the bytes still decide there (415 when they do not match). null: download only",
  })
  previewKind!: PreviewKind | null;
}

export class MessageMetaDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) threadId!: string;
  @ApiProperty({ type: () => AddrDto, nullable: true }) from!: AddrDto | null;
  @ApiProperty({ type: () => [AddrDto] }) to!: AddrDto[];
  @ApiProperty({ type: () => [AddrDto] }) cc!: AddrDto[];
  @ApiProperty({ type: () => [AddrDto] }) bcc!: AddrDto[];
  @ApiProperty({ type: () => [AddrDto] }) replyTo!: AddrDto[];
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Date header" }) sentAt!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) receivedAt!: string;
  @ApiProperty({ type: Boolean }) seen!: boolean;
  @ApiProperty({ type: Boolean }) flagged!: boolean;
  @ApiProperty({ type: Boolean }) answered!: boolean;
  @ApiProperty({ type: Boolean }) draft!: boolean;
  @ApiProperty({ type: String, format: "uuid", nullable: true, description: "The editable draft this IMAP copy belongs to (header X-DT-Draft-Id, linked only to an existing draft of the mailbox)" }) draftId!: string | null;
  @ApiProperty({ type: Boolean, description: "Sent from one of the caller's own addresses" }) isSelf!: boolean;
  @ApiProperty({ type: Boolean, description: "The user's own copy: it sits in this mailbox's Sent or Drafts folder (by location, not by the From header, which anyone can forge). Clients show its remote images without asking." }) ownCopy!: boolean;
  @ApiProperty({ type: String, nullable: true }) snippet!: string | null;
  @ApiProperty({ type: String, enum: BODY_STATES }) bodyState!: (typeof BODY_STATES)[number];
  @ApiProperty({ type: Boolean }) hasRemoteImages!: boolean;
  @ApiProperty({ type: () => [AttachmentMetaDto] }) attachments!: AttachmentMetaDto[];
  @ApiProperty({ type: () => UnsubscribeDto, nullable: true, description: "List-Unsubscribe of a received message (TASK-061); null: none, or the user's own copy" })
  unsubscribe!: UnsubscribeDto | null;
}

export class ThreadDetailDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String, nullable: true }) subject!: string | null;
  @ApiProperty({ type: [String] }) folderIds!: string[];
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Snoozed until then (TASK-059); null = not snoozed" }) snoozedUntil!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Back from snooze at this time while it still explains the position (TASK-075); null otherwise" }) wokeAt!: string | null;
  @ApiProperty({ type: () => [MessageMetaDto], description: "Oldest first" }) messages!: MessageMetaDto[];
}

export class MessageBodyQueryDto {
  @ApiPropertyOptional({ type: String, enum: ["blocked", "shown"], default: "blocked", description: "shown: remote images load through the image proxy" })
  @IsOptional()
  @IsIn(["blocked", "shown"])
  images: "blocked" | "shown" = "blocked";
}

export class MessageBodyDto {
  @ApiProperty({ type: String, enum: BODY_STATES, description: "pending: the fetch is requested; ask again on the message's next change record" })
  state!: (typeof BODY_STATES)[number];
  @ApiProperty({ type: String, nullable: true }) text!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Sanitised HTML; render it in a sandboxed iframe. Blocked remote images keep their URL in data-dt-src" })
  html!: string | null;
  @ApiProperty({ type: "integer", description: "Remote images in the HTML (blocked unless images=shown)" }) remoteImages!: number;
  @ApiProperty({ type: Boolean, description: "Part of the body is missing: a text part was longer than the stored limit, or the HTML had more tags than the sanitiser budget" }) truncated!: boolean;
}
