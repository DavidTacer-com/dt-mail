import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { REWRITE_ACTIONS, TONES, TRANSLATE_LANGUAGES, type RewriteAction, type Tone, type TranslateLanguage } from "./prompts/index.js";

// Bodies of the summary and composer-assist endpoints (TASK-028). Mail content never comes from the client for the
// thread features: the api reads the caller's own messages.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const LOCALES = ["sl", "en"] as const;
export const LANGUAGE_CODES = Object.keys(TRANSLATE_LANGUAGES) as TranslateLanguage[];
/** Longest text the composer may send for a rewrite (characters). */
export const REWRITE_MAX_CHARS = 30_000;

export class SummarizeDto {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  threadId!: string;

  @ApiPropertyOptional({ type: String, enum: LOCALES, description: "Language of the summary (the UI language); default the account's" })
  @IsOptional()
  @IsIn(LOCALES)
  locale?: "sl" | "en";
}

export class SummaryQueryDto {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  threadId!: string;
}

/** The stored summary of a thread (TASK-028b). Never the model or provider: those are technical (ADR-060). */
export class StoredSummaryDto {
  @ApiProperty({ type: String, description: "Plain text as streamed: bullets `- `, an optional open-questions heading" })
  text!: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, enum: LOCALES })
  language!: "sl" | "en";

  @ApiProperty({ type: String, format: "uuid", description: "The newest message the summary covered" })
  basedOnMessageId!: string;

  @ApiProperty({ type: Number, description: "Older messages the context cap left out when it was made" })
  omittedBlocks!: number;

  @ApiProperty({ type: Number, description: "Messages (not drafts) newer than `basedOnMessageId`: > 0 = the summary is stale" })
  newMessages!: number;
}

export class SummaryResponseDto {
  @ApiProperty({ type: StoredSummaryDto, nullable: true, description: "null: no summary stored for this thread" })
  summary!: StoredSummaryDto | null;
}

export class DraftReplyDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "The thread; may be left out when `messageId` is given (a reopened reply draft knows only its message)" })
  @IsOptional()
  @Matches(UUID)
  threadId?: string;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "The message to answer (of this thread); default the thread's newest one. One of the two is required" })
  @IsOptional()
  @Matches(UUID)
  messageId?: string;

  @ApiProperty({ type: String, minLength: 1, maxLength: 1000, description: "What the reply should say, in the user's words" })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  instruction!: string;

  @ApiPropertyOptional({ type: String, enum: TONES, default: "neutral" })
  @IsOptional()
  @IsIn(TONES)
  tone?: Tone;
}

export class RewriteDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: REWRITE_MAX_CHARS, description: "The composer's selection, or its whole body, as plain text" })
  @IsString()
  @MinLength(1)
  @MaxLength(REWRITE_MAX_CHARS)
  text!: string;

  @ApiProperty({ type: String, enum: REWRITE_ACTIONS })
  @IsIn(REWRITE_ACTIONS)
  action!: RewriteAction;

  @ApiPropertyOptional({ type: String, enum: LANGUAGE_CODES, description: "Required with `translate`, not allowed otherwise" })
  @IsOptional()
  @IsIn(LANGUAGE_CODES)
  targetLanguage?: TranslateLanguage;
}
