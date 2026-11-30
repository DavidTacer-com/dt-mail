import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from "class-validator";

export const SUGGEST_Q_MAX = 200;
export const SUGGEST_LIMIT_DEFAULT = 8;
export const SUGGEST_LIMIT_MAX = 20;

export class SuggestQueryDto {
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: SUGGEST_Q_MAX,
    description:
      "What the user typed in a recipient field. Matches the start of the address and the start of any word of the name, case- and accent-insensitive (`zan` finds `Žan`). Never logged.",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(SUGGEST_Q_MAX)
  q!: string;

  @ApiPropertyOptional({ type: "integer", minimum: 1, maximum: SUGGEST_LIMIT_MAX, default: SUGGEST_LIMIT_DEFAULT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SUGGEST_LIMIT_MAX)
  limit: number = SUGGEST_LIMIT_DEFAULT;
}

export class ContactSuggestionDto {
  @ApiProperty({ type: String, description: "Lower-case address" })
  address!: string;

  @ApiProperty({ type: String, nullable: true, description: "The newest name seen with the address; null when none" })
  name!: string | null;
}

export class ContactSuggestionsDto {
  @ApiProperty({ type: [ContactSuggestionDto], description: "Best first: people the user sent to, then people who only wrote to the user" })
  items!: ContactSuggestionDto[];
}
