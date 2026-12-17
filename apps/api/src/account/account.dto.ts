import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateBy, ValidateIf, ValidateNested, type ValidationOptions } from "class-validator";

/**
 * Characters of signature HTML accepted before cleaning (TASK-041b, ADR-070): pasted HTML (Outlook's especially) carries
 * a style block, Office comments and indentation that cleaning removes. The stored limit applies after cleaning.
 */
export const SIGNATURE_INPUT_MAX = 200_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Control characters (CR, LF, TAB, NUL, DEL, C1) and the Unicode line/paragraph separators (TASK-037). */
const NOT_SINGLE_LINE = /[\p{Cc}\u2028\u2029]/u;

/** A sender name goes into the From header: one line of printable text, issue `single_line` otherwise. */
function SingleLine(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy({ name: "singleLine", validator: { validate: (v: unknown) => typeof v !== "string" || !NOT_SINGLE_LINE.test(v), defaultMessage: () => "must be one line without control characters" } }, options);
}

export class MailboxDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) address!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ type: String, enum: ["ok", "syncing", "error"], description: "error: the server refused the stored password (sign in again); syncing: the inbox has not finished its first sync" })
  syncState!: "ok" | "syncing" | "error";
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastSyncedAt!: string | null;
  @ApiProperty({ type: Boolean, description: "The account's primary address (shown as the account, default sender); it cannot be removed" }) isPrimary!: boolean;
  @ApiProperty({ type: Boolean, description: "Its address signs in to this account: the primary and earlier primaries (ADR-052). Removing such a further mailbox ends that" })
  signIn!: boolean;
  @ApiProperty({ type: Boolean, description: "Added with manual server settings: it cannot become the primary (sign-in uses known servers only)" })
  manual!: boolean;
  @ApiProperty({ type: Boolean, description: "Paused for 7 days: its cached mail was deleted (TASK-023-3); a new password syncs it again" })
  cachePurged!: boolean;
}

/** TLS of a manual server: `tls` from the first byte (993, 465), `starttls` upgrade required (143, 587, 25). */
export const MANUAL_TLS = ["tls", "starttls"] as const;
export type ManualTls = (typeof MANUAL_TLS)[number];

class ManualEndpointDto {
  @ApiProperty({ type: String, maxLength: 253, example: "imap.example.com", description: "Host name (no IP literal); must resolve to public addresses only" })
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  host!: string;

  @ApiProperty({ type: String, enum: MANUAL_TLS })
  @IsIn(MANUAL_TLS)
  tls!: ManualTls;
}

export class ManualImapDto extends ManualEndpointDto {
  @ApiProperty({ type: "integer", enum: [993, 143] })
  @IsInt()
  @IsIn([993, 143])
  port!: number;
}

export class ManualSmtpDto extends ManualEndpointDto {
  @ApiProperty({ type: "integer", enum: [465, 587, 25] })
  @IsInt()
  @IsIn([465, 587, 25])
  port!: number;
}

export class ManualServerDto {
  @ApiProperty({ type: () => ManualImapDto })
  @ValidateNested()
  @Type(() => ManualImapDto)
  imap!: ManualImapDto;

  @ApiProperty({ type: () => ManualSmtpDto })
  @ValidateNested()
  @Type(() => ManualSmtpDto)
  smtp!: ManualSmtpDto;

  @ApiPropertyOptional({ type: String, maxLength: 254, description: "IMAP/SMTP login name; default: the address" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  username?: string;
}

export class AddMailboxDto {
  @ApiProperty({ type: String, maxLength: 254, example: "ana@example.com" })
  @IsString()
  @MinLength(3)
  @MaxLength(254)
  email!: string;

  @ApiProperty({ type: String, maxLength: 1024, description: "The mailbox password (or an app password)" })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;

  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @SingleLine()
  displayName?: string | null;

  @ApiPropertyOptional({ type: () => ManualServerDto, description: "Only for an address without a preconfigured server (after 400 `server`/`unknown_server`)" })
  @IsOptional()
  @ValidateNested()
  @Type(() => ManualServerDto)
  manual?: ManualServerDto;
}

export class UpdateMailboxDto {
  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true, description: "null clears it" })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(200)
  @SingleLine()
  displayName?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 1024, description: "New mailbox password; checked against the server, then stored; resumes a paused mailbox" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password?: string;
}

export class MakePrimaryDto {
  @ApiProperty({ type: String, maxLength: 1024, description: "The mailbox's current password; checked by IMAP login like sign-in" })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;
}

export class MailboxIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}

export class MailboxListDto {
  @ApiProperty({ type: () => [MailboxDto] }) items!: MailboxDto[];
}

export const SPECIAL_USES = ["inbox", "drafts", "sent", "trash", "junk", "archive", "all", "flagged"] as const;

export class FolderDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) path!: string;
  @ApiProperty({ type: String, nullable: true }) parentPath!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "The server's hierarchy delimiter; null for a flat namespace" }) delimiter!: string | null;
  @ApiProperty({ type: String, enum: SPECIAL_USES, nullable: true }) specialUse!: (typeof SPECIAL_USES)[number] | null;
  @ApiProperty({ type: Boolean, description: "A user folder: can be renamed and deleted, and hold subfolders (TASK-067). Role folders and INBOX never" }) manageable!: boolean;
  @ApiProperty({ type: "integer", minimum: 0 }) unreadCount!: number;
  @ApiProperty({ type: "integer", minimum: 0 }) totalCount!: number;
}

export class FolderListDto {
  @ApiProperty({ type: () => [FolderDto] }) items!: FolderDto[];
}

export class FolderQueryDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "Only this mailbox's folders (default: all of the user's mailboxes)" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;
}

export const VIEWS = ["inbox", "starred", "drafts", "sent", "archive", "trash", "junk"] as const;
export type View = (typeof VIEWS)[number];

export class ViewDto {
  @ApiProperty({ type: String, enum: VIEWS }) view!: View;
  @ApiProperty({ type: "integer", minimum: 0 }) unreadCount!: number;
  @ApiProperty({ type: "integer", minimum: 0 }) totalCount!: number;
}

export class ViewListDto {
  @ApiProperty({ type: () => [ViewDto] }) items!: ViewDto[];
}

export class IdentityDto {
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String }) address!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "The mailbox's cleaned signature HTML (TASK-041); null = none" }) signatureHtml!: string | null;
  @ApiProperty({ type: String, enum: ["simple", "html"], description: "How the signature was written (TASK-041b): `html` is inserted as one block, never re-parsed by the editor" })
  signatureMode!: "simple" | "html";
  @ApiProperty({ type: Boolean, description: "Insert the signature in new messages" }) signatureOnNew!: boolean;
  @ApiProperty({ type: Boolean, description: "Insert the signature in replies and forwards" }) signatureOnReply!: boolean;
  @ApiProperty({ type: Boolean, description: "The primary mailbox" }) isDefault!: boolean;
}

export class IdentityListDto {
  @ApiProperty({ type: () => [IdentityDto] }) items!: IdentityDto[];
}


/** A mailbox's signature (TASK-041, ADR-067; modes TASK-041b, ADR-070). */
export class SignatureDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Cleaned HTML as stored; null = no signature. `simple`: paragraphs, line breaks, bold, italic, underline, lists, https/mailto links, https images. `html`: also tables, divs, spans, headings, rules and inline styles from a safe list",
  })
  html!: string | null;
  @ApiProperty({ type: String, enum: ["simple", "html"], description: "`simple`: written in the editor (≤ 10 240 bytes); `html`: pasted HTML code (≤ 32 768 bytes)" })
  mode!: "simple" | "html";
  @ApiProperty({ type: Boolean, description: "The composer inserts it in new messages (default true)" }) onNew!: boolean;
  @ApiProperty({ type: Boolean, description: "The composer inserts it in replies and forwards, and a forward draft starts with it (default true)" }) onReply!: boolean;
}

/** Signature input of `PUT /mailboxes/:id/signature`: the HTML is cleaned on the server; options left out stay as they are. */
export class PutSignatureDto {
  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: SIGNATURE_INPUT_MAX,
    description:
      "HTML; cleaned by the rules of the mode before it is stored (scripts, event handlers, frames, forms, url() and data:/http: images go). Empty or blank = no signature. At most 10 240 (`simple`) or 32 768 (`html`) UTF-8 bytes after cleaning (400 `too_large`)",
  })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SIGNATURE_INPUT_MAX)
  html!: string | null;

  @ApiPropertyOptional({ type: String, enum: ["simple", "html"], description: "Left out: the stored mode" })
  @IsOptional()
  @IsIn(["simple", "html"])
  mode?: "simple" | "html";

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  onNew?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  onReply?: boolean;
}

/** `POST /signatures/preview`: what a signature would be stored as (TASK-041b, ADR-070). */
export class SignaturePreviewInputDto {
  @ApiProperty({ type: String, maxLength: SIGNATURE_INPUT_MAX })
  @IsString()
  @MaxLength(SIGNATURE_INPUT_MAX)
  html!: string;

  @ApiProperty({ type: String, enum: ["simple", "html"] })
  @IsIn(["simple", "html"])
  mode!: "simple" | "html";
}

/** Names of what the HTML cleaning removed (never content). */
export class SignatureRemovedDto {
  @ApiProperty({ type: [String], description: "Element names (`script`, `iframe`, `style` …)" }) tags!: string[];
  @ApiProperty({ type: [String], description: "Attribute names (`onclick`, `class`, `id` …)" }) attributes!: string[];
  @ApiProperty({ type: [String], description: "CSS properties (`position`, `background-image` …)" }) styles!: string[];
  @ApiProperty({ type: "integer", minimum: 0, description: "Images dropped (only https images stay)" }) images!: number;
  @ApiProperty({ type: "integer", minimum: 0, description: "Links that lost their target (only https, mailto, tel stay)" }) links!: number;
}

export class SignaturePreviewDto {
  @ApiProperty({ type: String, description: "The cleaned HTML, as `PUT` would store it" }) html!: string;
  @ApiProperty({ type: "integer", minimum: 0, description: "Its UTF-8 bytes" }) bytes!: number;
  @ApiProperty({ type: "integer", description: "The limit for this mode" }) maxBytes!: number;
  @ApiProperty({ type: () => SignatureRemovedDto, nullable: true, description: "What was removed (`html` mode only; null for `simple`)" })
  removed!: SignatureRemovedDto | null;
}

/** `POST /mailboxes/sync-now` (TASK-071, ADR-086): one of the caller's mailboxes, or all of them when left out. */
export class SyncNowInputDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "Only this mailbox (one of the caller's); default: all of them" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;
}

export class SyncNowDto {
  @ApiProperty({
    type: String,
    format: "date-time",
    description: "Server time of the request. A listed mailbox has been checked once its `lastSyncedAt` (GET /mailboxes) is at or after it",
  })
  requestedAt!: string;
  @ApiProperty({ type: String, format: "uuid", isArray: true, description: "Mailboxes the worker was asked to check now (active ones)" })
  mailboxIds!: string[];
  @ApiProperty({ type: String, format: "uuid", isArray: true, description: "Mailboxes not checked: paused because the server refused the stored password (a new password resumes them)" })
  paused!: string[];
  @ApiProperty({ type: Boolean, description: "true: the caller asked less than 10 s ago; nothing new was sent and the earlier request's answer is returned" })
  coalesced!: boolean;
}
