import { ApiProperty } from "@nestjs/swagger";
import { AUTO_REPLY_BODY_MAX, AUTO_REPLY_SUBJECT_MAX } from "@dt-mail/core";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsISO8601, IsString, Matches, MaxLength, ValidateIf, ValidateNested } from "class-validator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A mailbox that answers; `subject` and `body` both null = the shared text, both set = its own (TASK-083). */
export class AutoReplyMailboxDto {
  @ApiProperty({ type: String, format: "uuid", description: "One of the caller's mailboxes" })
  @Matches(UUID)
  mailboxId!: string;

  @ApiProperty({ type: String, nullable: true, maxLength: AUTO_REPLY_SUBJECT_MAX, description: "Own subject (empty = \"Re: <original subject>\"); null with `body` null = the shared text" })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(AUTO_REPLY_SUBJECT_MAX)
  subject!: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: AUTO_REPLY_BODY_MAX, description: "Own text (plain); null with `subject` null = the shared text" })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(AUTO_REPLY_BODY_MAX)
  body!: string | null;
}

export class AutoReplyInputDto {
  @ApiProperty({ type: Boolean, description: "Switched on (answers only inside the window, if one is set)" })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "First moment it answers; null = from now" })
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  startsAt!: string | null;

  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "It stops answering at this moment; null = until switched off" })
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  endsAt!: string | null;

  @ApiProperty({ type: String, maxLength: AUTO_REPLY_SUBJECT_MAX, description: "Shared subject; empty = \"Re: <original subject>\"" })
  @IsString()
  @MaxLength(AUTO_REPLY_SUBJECT_MAX)
  subject!: string;

  @ApiProperty({ type: String, maxLength: AUTO_REPLY_BODY_MAX, description: "Shared text (plain)" })
  @IsString()
  @MaxLength(AUTO_REPLY_BODY_MAX)
  body!: string;

  @ApiProperty({ type: [AutoReplyMailboxDto], description: "The mailboxes that answer (others do not)" })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AutoReplyMailboxDto)
  mailboxes!: AutoReplyMailboxDto[];
}

export class AutoReplyDto extends AutoReplyInputDto {
  @ApiProperty({ type: Boolean, description: "Answering right now: switched on, inside the window, at least one mailbox" })
  active!: boolean;
}
