import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { NUDGE_DAY_OPTIONS, type NudgeDays } from "@dt-mail/core";
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { DOMAIN, ThreadSummaryDto } from "../mail/mail.dto.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** At most this many reminders are listed (newest first); more would not be "a few at the top of the Inbox". */
export const NUDGES_MAX = 20;

export class NudgeListQueryDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "One of the caller's mailboxes; omitted = all of them" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 253, description: "A domain group (ADR-049); not with mailboxId" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  @Matches(DOMAIN)
  domain?: string;
}

export class NudgeDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid", description: "The user's own message nobody answered (reply all to it is the follow-up)" }) messageId!: string;
  @ApiProperty({ type: String, format: "date-time", description: "When that message was sent" }) sentAt!: string;
  @ApiProperty({ type: String, format: "date-time", description: "When the reminder appeared" }) dueAt!: string;
  @ApiProperty({ type: ThreadSummaryDto }) thread!: ThreadSummaryDto;
}

export class NudgeListDto {
  @ApiProperty({ type: [NudgeDto] }) items!: NudgeDto[];
}

export class NudgeSettingsDto {
  @ApiProperty({ type: "integer", enum: NUDGE_DAY_OPTIONS, description: "Days without an answer before a reminder; 0 = off" })
  @IsIn(NUDGE_DAY_OPTIONS)
  days!: NudgeDays;
}
