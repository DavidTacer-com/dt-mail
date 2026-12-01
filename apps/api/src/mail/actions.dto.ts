import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from "class-validator";
import { DOMAIN, MessageMetaDto, THREAD_VIEWS, ThreadSummaryDto, type ThreadView } from "./mail.dto.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const THREAD_ACTIONS = ["markRead", "markUnread", "star", "unstar", "archive", "moveToInbox", "trash", "untrash", "spam", "notSpam", "move", "deleteForever", "discardDrafts", "restore"] as const;
export type ThreadAction = (typeof THREAD_ACTIONS)[number];
export const MESSAGE_ACTIONS = ["markRead", "markUnread", "star", "unstar", "restore"] as const;
export type MessageAction = (typeof MESSAGE_ACTIONS)[number];
export const MAX_ACTION_IDS = 500;

export class ThreadActionsBodyDto {
  @ApiPropertyOptional({ type: [String], minItems: 1, maxItems: MAX_ACTION_IDS, description: "Required except for `restore`" })
  @ValidateIf((o: ThreadActionsBodyDto) => o.action !== "restore" || o.threadIds !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ACTION_IDS)
  @ArrayUnique()
  @Matches(UUID, { each: true })
  threadIds?: string[];

  @ApiProperty({
    type: String,
    enum: THREAD_ACTIONS,
    description:
      "Flags: markRead, markUnread, star, unstar. Moves (whole threads): archive (Inbox → Archive), moveToInbox (Archive and ordinary folders → Inbox), trash (all but Drafts → Trash), untrash (Trash → Inbox, the user's own mail → Sent), spam (Inbox, Archive, ordinary → Junk), notSpam (Junk → Inbox), move (all but Sent, Drafts, Trash and Junk → `folderId`). deleteForever: the threads' messages in Trash are deleted for good (their copies in other folders stay; no undo). discardDrafts (TASK-018h): the threads' drafts (Drafts folder, or `\\Draft` outside Trash and Junk) are deleted for good, the app's own draft rows with them; every other message stays where it is (no undo). restore: undo.",
  })
  @IsIn(THREAD_ACTIONS)
  action!: ThreadAction;

  @ApiPropertyOptional({
    type: String,
    enum: THREAD_VIEWS,
    description: "The view the action was taken in (TASK-018h). With `drafts`, moves (archive, trash, spam, move, …) answer 400 `not_in_drafts`: deleting there is `discardDrafts`",
  })
  @IsOptional()
  @IsIn(THREAD_VIEWS)
  view?: ThreadView;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Target folder of `move` (required for it; the threads' mailbox)" })
  @IsOptional()
  @Matches(UUID)
  folderId?: string;

  @ApiPropertyOptional({ type: String, maxLength: 100, description: "`restore`: the `undo.token` of an earlier action" })
  @ValidateIf((o: ThreadActionsBodyDto) => o.action === "restore")
  @Matches(UUID)
  @MaxLength(100)
  undoToken?: string;
}

export class MessageActionsBodyDto {
  @ApiPropertyOptional({ type: [String], minItems: 1, maxItems: MAX_ACTION_IDS, description: "Required except for `restore`" })
  @ValidateIf((o: MessageActionsBodyDto) => o.action !== "restore" || o.messageIds !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ACTION_IDS)
  @ArrayUnique()
  @Matches(UUID, { each: true })
  messageIds?: string[];

  @ApiProperty({ type: String, enum: MESSAGE_ACTIONS })
  @IsIn(MESSAGE_ACTIONS)
  action!: MessageAction;

  @ApiPropertyOptional({ type: String, maxLength: 100, description: "`restore`: the `undo.token` of an earlier action" })
  @ValidateIf((o: MessageActionsBodyDto) => o.action === "restore")
  @Matches(UUID)
  @MaxLength(100)
  undoToken?: string;
}

export class UndoDto {
  @ApiProperty({ type: String, description: "Opaque; send it with action `restore` to undo exactly this action (single use)" }) token!: string;
  @ApiProperty({ type: String, format: "date-time" }) expiresAt!: string;
}

export class ThreadActionsResponseDto {
  @ApiProperty({ type: () => [ThreadSummaryDto], description: "The affected threads after the change (local; IMAP follows)" }) items!: ThreadSummaryDto[];
  @ApiProperty({ type: () => UndoDto, nullable: true, description: "null when nothing changed, and for `restore`" }) undo!: UndoDto | null;
}

export class MessageActionsResponseDto {
  @ApiProperty({ type: () => [MessageMetaDto] }) items!: MessageMetaDto[];
  @ApiProperty({ type: () => UndoDto, nullable: true }) undo!: UndoDto | null;
}

export class EmptyTrashBodyDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "Only this mailbox's Trash; all of the caller's mailboxes when absent" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 253, description: "Only the Trash of the caller's mailboxes in this domain (a domain group, ADR-049); 404 when the caller has none there; not with mailboxId" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  @Matches(DOMAIN)
  domain?: string;
}

export class EmptyTrashResponseDto {
  @ApiProperty({ type: Number, description: "Messages removed from Trash (locally at once; the worker expunges them on the server)" }) removed!: number;
}
