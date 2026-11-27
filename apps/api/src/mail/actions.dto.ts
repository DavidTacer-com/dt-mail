import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, Matches, MaxLength, ValidateIf } from "class-validator";
import { MessageMetaDto, ThreadSummaryDto } from "./mail.dto.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const THREAD_ACTIONS = ["markRead", "markUnread", "star", "unstar", "archive", "moveToInbox", "trash", "untrash", "spam", "notSpam", "move", "restore"] as const;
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

  @ApiProperty({ type: String, enum: THREAD_ACTIONS, description: "Moves (archive, trash, spam, move, …) arrive with TASK-013-2" })
  @IsIn(THREAD_ACTIONS)
  action!: ThreadAction;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Target folder of `move` (same mailbox)" })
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
