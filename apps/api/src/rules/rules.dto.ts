import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, ValidateIf, ValidateNested } from "class-validator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A user can have this many rules and this many blocked senders (TASK-060, ADR-079). */
export const MAX_RULES = 100;
export const MAX_BLOCKED = 1000;
/** Longest condition text. */
export const CONDITION_MAX = 200;

export const RULE_MOVES = ["archive", "spam", "trash", "folder"] as const;
export type RuleMoveDto = (typeof RULE_MOVES)[number];

/** All-of: every condition that is set must match. Text conditions are case-insensitive "contains"; null = any. */
export class RuleConditionsDto {
  @ApiProperty({ type: String, nullable: true, maxLength: CONDITION_MAX, description: "Sender name or address contains (an address, a domain like `@example.com`, a name)" })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(CONDITION_MAX)
  from!: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: CONDITION_MAX, description: "A To or Cc recipient's name or address contains" })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(CONDITION_MAX)
  to!: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: CONDITION_MAX, description: "Subject contains" })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(CONDITION_MAX)
  subject!: string | null;

  @ApiProperty({ type: Boolean, description: "Only mail with an attachment; false = any" })
  @IsBoolean()
  hasAttachment!: boolean;
}

/** Flags, and at most one move. A folder move needs a rule for one mailbox and a folder of it. */
export class RuleActionsDto {
  @ApiProperty({ type: Boolean }) @IsBoolean() markRead!: boolean;
  @ApiProperty({ type: Boolean }) @IsBoolean() star!: boolean;

  @ApiProperty({ type: String, enum: RULE_MOVES, nullable: true, description: "`archive`, `spam`, `trash`, `folder` (needs `folderId`), or null = stays in the Inbox" })
  @ValidateIf((_, v) => v !== null)
  @IsIn(RULE_MOVES)
  moveTo!: RuleMoveDto | null;

  @ApiProperty({ type: String, format: "uuid", nullable: true, description: "Target of `moveTo: folder`; null otherwise" })
  @ValidateIf((_, v) => v !== null)
  @Matches(UUID)
  folderId!: string | null;
}

export class RuleInputDto {
  @ApiProperty({ type: String, format: "uuid", nullable: true, description: "One of the caller's mailboxes; null = every mailbox" })
  @ValidateIf((_, v) => v !== null)
  @Matches(UUID)
  mailboxId!: string | null;

  @ApiProperty({ type: Boolean }) @IsBoolean() enabled!: boolean;

  @ApiProperty({ type: RuleConditionsDto })
  @ValidateNested()
  @Type(() => RuleConditionsDto)
  conditions!: RuleConditionsDto;

  @ApiProperty({ type: RuleActionsDto })
  @ValidateNested()
  @Type(() => RuleActionsDto)
  actions!: RuleActionsDto;
}

export class CreateRuleDto extends RuleInputDto {
  @ApiPropertyOptional({ type: Boolean, description: "Also apply the rule to the newest existing mail in the Inbox (up to 1000 per mailbox), in the background" })
  @IsOptional()
  @IsBoolean()
  applyToExisting?: boolean;
}

export class RuleDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid", nullable: true }) mailboxId!: string | null;
  @ApiProperty({ type: Boolean }) enabled!: boolean;
  @ApiProperty({ type: Number, description: "0-based order; rules run in this order" }) position!: number;
  @ApiProperty({ type: RuleConditionsDto }) conditions!: RuleConditionsDto;
  @ApiProperty({ type: RuleActionsDto }) actions!: RuleActionsDto;
  @ApiProperty({ type: Boolean, description: "A folder rule whose folder is gone: it moves nothing until edited" }) folderMissing!: boolean;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt!: string;
}

export class CreatedRuleDto extends RuleDto {
  @ApiProperty({ type: Number, description: "Existing Inbox messages queued for the rule (applyToExisting); 0 otherwise" }) queued!: number;
}

export class RuleListDto {
  @ApiProperty({ type: [RuleDto] }) items!: RuleDto[];
}

export class RuleOrderDto {
  @ApiProperty({ type: [String], format: "uuid", maxItems: MAX_RULES, description: "Every rule id of the caller, in the new order" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RULES)
  @Matches(UUID, { each: true })
  ids!: string[];
}

export class IdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}

export class BlockSenderDto {
  @ApiProperty({ type: String, maxLength: 254, description: "The sender's address (the From address of the mail)" })
  @IsString()
  @MaxLength(254)
  address!: string;

  @ApiPropertyOptional({ type: Boolean, description: "Block the whole domain of the address instead of the address" })
  @IsOptional()
  @IsBoolean()
  wholeDomain?: boolean;
}

export class BlockedSenderDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, enum: ["address", "domain"] }) kind!: "address" | "domain";
  @ApiProperty({ type: String, description: "Lower-case address or domain" }) value!: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
}

export class BlockedSenderListDto {
  @ApiProperty({ type: [BlockedSenderDto] }) items!: BlockedSenderDto[];
}
