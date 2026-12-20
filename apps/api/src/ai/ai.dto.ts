import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import type { AiMode, AiProviderKind } from "@dt-mail/db";
import { OPENAI_MODEL_ID } from "./ai.config.js";

export const AI_MODES = ["off", "byok", "managed"] as const;
export const AI_PROVIDERS = ["anthropic", "openai"] as const;
/** An API key: one token of letters, digits, `-`, `_` and `.` (the value is never echoed in an error). */
export const API_KEY = /^[A-Za-z0-9_.-]{20,300}$/;

export class AiKeyDto {
  @ApiProperty({ type: String, example: "Anthropic ••••a1B2", description: "Provider and the key's last four characters; the key itself is never returned" })
  label!: string;
  @ApiProperty({ type: String, enum: ["user", "tenant"], description: "The caller's own key or the organisation's" })
  source!: "user" | "tenant";
}

export class AiEndpointDto {
  @ApiProperty({ type: String, nullable: true, example: "https://api.openai.com/v1", description: "API prefix; null = the default" }) baseUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Model of the fast class (summaries); null = the default" }) modelFast!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Model of the smart class (drafts, assistant); null = the default" }) modelSmart!: string | null;
}

export class AiEndpointDefaultsDto {
  @ApiProperty({ type: String, example: "https://api.openai.com/v1" }) baseUrl!: string;
  @ApiProperty({ type: String }) modelFast!: string;
  @ApiProperty({ type: String }) modelSmart!: string;
}

export class AiUsageDto {
  @ApiProperty({ type: String, format: "date-time", description: "Start of the quota month (UTC)" }) periodStart!: string;
  @ApiProperty({ type: String, format: "date-time" }) periodEnd!: string;
  @ApiProperty({ type: Number, description: "Tokens used this month with a key of the user or tenant (shown only, no quota)" }) byokTokens!: number;
  @ApiProperty({ type: Number, description: "Tokens used this month on the managed plan" }) managedTokens!: number;
  @ApiProperty({ type: Number, nullable: true, description: "Monthly managed quota; null when the managed plan is not allowed" }) managedQuota!: number | null;
}

export class AiSettingsDto {
  @ApiProperty({ type: String, enum: AI_MODES, description: "The mode that applies now (the caller's choice, else the organisation's, else off)" })
  mode!: AiMode;
  @ApiProperty({ type: String, enum: AI_MODES, nullable: true, description: "The caller's own choice; null = follow the organisation" })
  choice!: AiMode | null;
  @ApiProperty({ type: Boolean, description: "A call would be accepted now" }) ready!: boolean;
  @ApiProperty({ type: String, enum: ["off", "no_key", "managed_not_allowed", "managed_unavailable"], nullable: true, description: "Why not, when not ready" })
  reason!: "off" | "no_key" | "managed_not_allowed" | "managed_unavailable" | null;
  @ApiProperty({ type: String, enum: AI_PROVIDERS, description: "Provider of own-key mode: of the key it would use, else the caller's choice. The managed plan is always the platform's provider." })
  provider!: AiProviderKind;
  @ApiProperty({ type: AiEndpointDto, nullable: true, description: "The caller's own OpenAI-compatible endpoint (provider `openai`); null otherwise" })
  endpoint!: AiEndpointDto | null;
  @ApiProperty({ type: AiEndpointDefaultsDto, description: "What an OpenAI-compatible endpoint uses when a field is left empty" })
  openaiDefaults!: AiEndpointDefaultsDto;
  @ApiProperty({ type: AiKeyDto, nullable: true, description: "The key own-key mode would use" }) key!: AiKeyDto | null;
  @ApiProperty({ type: Boolean, description: "The managed plan is enabled for the caller (by a platform admin)" }) managedAllowed!: boolean;
  @ApiProperty({ type: Boolean, description: "The server has the platform key" }) managedAvailable!: boolean;
  @ApiProperty({ type: AiUsageDto }) usage!: AiUsageDto;
}

export class UpdateAiSettingsDto {
  @ApiPropertyOptional({ type: String, enum: AI_MODES, nullable: true, description: "null = follow the organisation. `byok` needs a key; `managed` needs the plan" })
  @IsOptional()
  @IsIn([...AI_MODES, null])
  mode?: AiMode | null;

  @ApiPropertyOptional({ type: String, minLength: 20, maxLength: 300, description: "A new own key; checked with the provider before it is stored (sealed). Never returned." })
  @IsOptional()
  @Matches(API_KEY)
  apiKey?: string;

  @ApiPropertyOptional({ type: Boolean, description: "Delete the caller's own key (own-key mode then turns off unless the organisation has a key)" })
  @IsOptional()
  @IsBoolean()
  removeKey?: boolean;

  @ApiPropertyOptional({ type: String, enum: AI_PROVIDERS, description: "Provider of the own key. Changing it needs a new `apiKey` in the same request when a key is stored." })
  @IsOptional()
  @IsIn(AI_PROVIDERS)
  provider?: AiProviderKind;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 300, description: "OpenAI-compatible only: https API prefix on a public host; null or empty = the default" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  baseUrl?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: "OpenAI-compatible only: model of the fast class; null or empty = the default" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @Matches(OPENAI_MODEL_ID)
  modelFast?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: "OpenAI-compatible only: model of the smart class; null or empty = the default" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @Matches(OPENAI_MODEL_ID)
  modelSmart?: string | null;
}

export class AiTestDto {
  @ApiPropertyOptional({ type: String, minLength: 20, maxLength: 300, description: "Check this key instead of the stored one (it is not stored)" })
  @IsOptional()
  @Matches(API_KEY)
  apiKey?: string;

  @ApiPropertyOptional({ type: String, enum: AI_PROVIDERS, description: "With `apiKey`: the provider to check it with (default: the caller's)" })
  @IsOptional()
  @IsIn(AI_PROVIDERS)
  provider?: AiProviderKind;

  @ApiPropertyOptional({ type: String, maxLength: 300, description: "With `apiKey` and provider `openai`: the endpoint to check it at (default: the caller's or the default)" })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  baseUrl?: string;
}

export class AiTestResultDto {
  @ApiProperty({ type: Boolean }) ok!: boolean;
  @ApiProperty({ type: String, example: "Anthropic ••••a1B2" }) label!: string;
}

export class AiPingDto {
  @ApiPropertyOptional({ type: String, enum: ["fast", "smart"], default: "fast" })
  @IsOptional()
  @IsIn(["fast", "smart"])
  modelClass?: "fast" | "smart";
}
