import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";
import { DOMAIN } from "../mail/mail.dto.js";

// Body of POST /ai/assistant (TASK-029). The conversation lives in the client for the tab session; the api keeps none of
// it (only metering rows).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ASSISTANT_MAX_MESSAGES = 30;
export const ASSISTANT_MESSAGE_CHARS = 8_000;

export class AssistantMessageDto {
  @ApiProperty({ type: String, enum: ["user", "assistant"] })
  @IsIn(["user", "assistant"])
  role!: "user" | "assistant";

  @ApiProperty({ type: String, minLength: 1, maxLength: ASSISTANT_MESSAGE_CHARS, description: "The user's question, or an earlier answer of the assistant (text only)" })
  @IsString()
  @MinLength(1)
  @MaxLength(ASSISTANT_MESSAGE_CHARS)
  text!: string;
}

export class AssistantDto {
  @ApiProperty({ type: () => [AssistantMessageDto], minItems: 1, maxItems: ASSISTANT_MAX_MESSAGES, description: "The conversation, oldest first; the first and the last are the user's" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ASSISTANT_MAX_MESSAGES)
  @ValidateNested({ each: true })
  @Type(() => AssistantMessageDto)
  messages!: AssistantMessageDto[];

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Scope: one of the caller's mailboxes; omitted = all of them (All inboxes)" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 253, description: "Scope: a domain group (ADR-049); not with mailboxId" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  @Matches(DOMAIN)
  domain?: string;

  @ApiPropertyOptional({ type: String, maxLength: 64, description: "IANA time zone of before:/after: dates in searches; default UTC" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tz?: string;
}
