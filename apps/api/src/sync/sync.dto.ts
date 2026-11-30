import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import type { ChangeEntity, ChangeOp } from "@dt-mail/db";
import { CURSOR_MAX_LENGTH } from "../common/cursor.js";

export const SYNC_LIMIT_DEFAULT = 200;
export const SYNC_LIMIT_MAX = 500;

export class SyncQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: CURSOR_MAX_LENGTH, description: "Opaque; cursor of the previous response. Omit to start from the beginning" })
  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_MAX_LENGTH)
  cursor?: string;

  @ApiPropertyOptional({ type: "integer", minimum: 1, maximum: SYNC_LIMIT_MAX, default: SYNC_LIMIT_DEFAULT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SYNC_LIMIT_MAX)
  limit: number = SYNC_LIMIT_DEFAULT;
}

export class ChangeDto {
  @ApiProperty({ type: String, description: "Position in the user's change log (decimal bigint)", example: "42" }) seq!: string;
  @ApiProperty({ type: String, enum: ["thread", "message", "label", "mailbox", "draft"] }) entity!: ChangeEntity;
  @ApiProperty({ type: String, format: "uuid" }) entityId!: string;
  @ApiProperty({ type: String, enum: ["upsert", "delete"] }) op!: ChangeOp;
  @ApiProperty({ type: String, format: "date-time" }) at!: string;
}

export class SyncResponseDto {
  @ApiProperty({ type: () => [ChangeDto] }) changes!: ChangeDto[];
  @ApiProperty({ type: String, description: "Send it as `cursor` next time; unchanged when there were no new changes" }) cursor!: string;
  @ApiProperty({ type: Boolean, description: "More changes are waiting; call again right away" }) hasMore!: boolean;
}
