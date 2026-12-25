import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { DOMAIN, THREAD_VIEWS, type ThreadView } from "../mail/mail.dto.js";
import { PageQueryDto } from "../common/page.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SEARCH_Q_MAX = 500;

export class SearchQueryDto extends PageQueryDto {
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: SEARCH_Q_MAX,
    description:
      'Words (the last one also as a prefix), "quoted phrases", -negation and operators: from:, to: (To/Cc/Bcc), subject:, has:attachment, is:unread, is:starred, in:inbox|sent|drafts|archive|trash|spam, before:/after:YYYY-MM-DD. Unknown operators are text. Trash and Spam are left out unless in:trash or in:spam asks for them. Never logged.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(SEARCH_Q_MAX)
  q!: string;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "One of the caller's mailboxes; omitted = all of them (All inboxes)" })
  @IsOptional()
  @Matches(UUID)
  mailboxId?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 253, description: "A domain group (ADR-049): the caller's mailboxes whose address is in this domain (after the last @, case-insensitive). 404 when the caller has none there; not with mailboxId" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  @Matches(DOMAIN)
  domain?: string;

  @ApiPropertyOptional({
    type: String,
    enum: THREAD_VIEWS,
    description:
      "Search only in this view (TASK-080): a message matches only where the view would list it (`folder` needs `folderId`; `inbox` leaves out snoozed threads, `snoozed` has only them; `trash` and `junk` are searched). Omitted = every folder except Trash and Spam",
  })
  @IsOptional()
  @IsIn(THREAD_VIEWS)
  view?: ThreadView;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Required for view=folder, not allowed otherwise; a folder of the caller's mailboxes in scope (else 404)" })
  @IsOptional()
  @Matches(UUID)
  folderId?: string;

  @ApiPropertyOptional({ type: Boolean, description: "With view: true = only threads with unread mail (view=inbox + unread=true is the web's Unread view)" })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value))
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({ type: String, maxLength: 64, default: "UTC", description: "IANA time zone of before:/after: dates (the client's), e.g. Europe/Ljubljana" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tz?: string;
}
