import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsInt, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from "class-validator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_RECIPIENTS = 100;
export const MAX_ATTACHMENTS = 50;
/**
 * A plain `local@domain.tld`: no quoted local part, no spaces, controls, quotes, commas, angle brackets, semicolons,
 * backslashes or brackets (IsEmail accepts `"a\r\nBcc: x"@b.c`), a dot in the domain. Unicode is allowed (IDN, SMTPUTF8).
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
export const PLAIN_ADDRESS = /^[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@[\\\]\u2028\u2029]+@[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@[\\\]\u2028\u2029]+\.[^\s\u0000-\u001f\u007f-\u009f"(),:;<>@.[\\\]\u2028\u2029]{2,}$/u;

export class AddrDto {
  @ApiProperty({ type: String, nullable: true, required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^[^\r\n]*$/)
  name?: string | null;

  @ApiProperty({ type: String, format: "email", maxLength: 254 })
  @IsString()
  @MaxLength(254)
  @IsEmail({ allow_display_name: false, allow_ip_domain: false, allow_utf8_local_part: true })
  @Matches(PLAIN_ADDRESS)
  address!: string;
}

export class DraftInputDto {
  @ApiProperty({ type: String, format: "uuid", description: "Sending mailbox; the draft is stored in its Drafts folder" })
  @Matches(UUID)
  mailboxId!: string;

  @ApiProperty({ type: String, format: "uuid", nullable: true, required: false })
  @IsOptional()
  @Matches(UUID)
  replyToMessageId?: string | null;

  @ApiProperty({ type: String, format: "uuid", nullable: true, required: false })
  @IsOptional()
  @Matches(UUID)
  forwardOfMessageId?: string | null;

  @ApiProperty({ type: () => [AddrDto] })
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @ValidateNested({ each: true })
  @Type(() => AddrDto)
  to!: AddrDto[];

  @ApiProperty({ type: () => [AddrDto] })
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @ValidateNested({ each: true })
  @Type(() => AddrDto)
  cc!: AddrDto[];

  @ApiProperty({ type: () => [AddrDto] })
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @ValidateNested({ each: true })
  @Type(() => AddrDto)
  bcc!: AddrDto[];

  @ApiProperty({ type: String, maxLength: 998 })
  @IsString()
  @MaxLength(998)
  subject!: string;

  @ApiProperty({ type: String, maxLength: 2_000_000, description: "Sanitised server-side before it is stored" })
  @IsString()
  @MaxLength(2_000_000)
  html!: string;

  @ApiProperty({ type: String, maxLength: 1_000_000 })
  @IsString()
  @MaxLength(1_000_000)
  text!: string;

  @ApiProperty({ type: [String], description: "Upload ids (POST /uploads) of the caller" })
  @IsArray()
  @ArrayMaxSize(MAX_ATTACHMENTS)
  @Matches(UUID, { each: true })
  attachmentIds!: string[];
}

export class DraftUpdateDto extends DraftInputDto {
  @ApiProperty({ type: Number, minimum: 1, description: "The version the client edited; a stale one is 409 conflict" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;

  @ApiProperty({
    type: Boolean,
    required: false,
    description:
      "Forward drafts (TASK-078): true removes the forwarded part for good (forwardedHtml/forwardedText become empty) and its inline images with it; the files stay. Sending it again is harmless.",
  })
  @IsOptional()
  @IsBoolean()
  dropForwarded?: boolean;
}

export class DraftIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}

export class UploadDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) filename!: string;
  @ApiProperty({ type: String }) mime!: string;
  @ApiProperty({ type: Number }) size!: number;
}

/** An attachment of a draft: an upload, or a copy of a forwarded message's attachment (TASK-018d). */
export class DraftAttachmentDto extends UploadDto {
  @ApiProperty({ enum: ["pending", "ready", "failed"], enumName: "DraftAttachmentState", description: "pending: a forwarded attachment the worker still fetches from the mail server; failed: it could not (errorCode)" })
  state!: "pending" | "ready" | "failed";
  @ApiProperty({ type: String, nullable: true, description: "Why a forwarded attachment failed: too_large, unavailable" }) errorCode!: string | null;
  @ApiProperty({ type: Boolean, description: "An inline image of the forwarded HTML (not shown as a file; removed with the forwarded part only)" }) inline!: boolean;
}

export class ForwardDto {
  @ApiProperty({ type: String, required: false, maxLength: 64, description: "IANA time zone for the date in the forwarded header (default Europe/Ljubljana)" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9_+\-/]+$/)
  timeZone?: string;
}

export class DraftAddrDto {
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String }) address!: string;
}

export class DraftDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String, format: "uuid", nullable: true }) replyToMessageId!: string | null;
  @ApiProperty({ type: String, format: "uuid", nullable: true }) forwardOfMessageId!: string | null;
  @ApiProperty({ type: () => [DraftAddrDto] }) to!: DraftAddrDto[];
  @ApiProperty({ type: () => [DraftAddrDto] }) cc!: DraftAddrDto[];
  @ApiProperty({ type: () => [DraftAddrDto] }) bcc!: DraftAddrDto[];
  @ApiProperty({ type: String }) subject!: string;
  @ApiProperty({ type: String, description: "Sanitised HTML" }) html!: string;
  @ApiProperty({ type: String }) text!: string;
  @ApiProperty({ type: [String] }) attachmentIds!: string[];
  @ApiProperty({ type: () => [DraftAttachmentDto] }) attachments!: DraftAttachmentDto[];
  @ApiProperty({ type: String, description: "Forward drafts: the forwarded header block and original as sanitised HTML (not editable; sent below `html`). Remote images stay blocked in data-dt-src, inline images point at short-lived attachment URLs. Empty otherwise." })
  forwardedHtml!: string;
  @ApiProperty({ type: String, description: "Forward drafts: the forwarded part as text (sent below `text`). Empty otherwise." })
  forwardedText!: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt!: string;
}
