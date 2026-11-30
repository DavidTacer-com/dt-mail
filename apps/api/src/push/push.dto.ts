import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PushMailboxSettingDto {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  mailboxId!: string;

  @ApiProperty({ type: Boolean, description: "New Inbox mail of this mailbox is notified" })
  @IsBoolean()
  enabled!: boolean;
}

export class PushMailboxDto extends PushMailboxSettingDto {
  @ApiProperty({ type: String }) address!: string;
}

export class PushSettingsDto {
  @ApiProperty({ type: String, nullable: true, description: "VAPID public key (base64url) for `applicationServerKey`; null = push is not set up on this server" })
  publicKey!: string | null;
  @ApiProperty({ type: Boolean, description: "Notifications say only \"Novo sporočilo v …\" (no sender, no subject)" })
  hideContent!: boolean;
  @ApiProperty({ type: [PushMailboxDto] }) mailboxes!: PushMailboxDto[];
}

export class UpdatePushSettingsDto {
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  hideContent?: boolean;

  @ApiPropertyOptional({ type: [PushMailboxSettingDto], maxItems: 100, description: "Only the mailboxes listed change" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PushMailboxSettingDto)
  mailboxes?: PushMailboxSettingDto[];
}

export class PushKeysDto {
  @ApiProperty({ type: String, maxLength: 100, description: "P-256 public key of the subscription, base64url" })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  p256dh!: string;

  @ApiProperty({ type: String, maxLength: 40, description: "Authentication secret, base64url" })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  auth!: string;
}

/** `PushSubscription.toJSON()` of the browser (Web Push). */
export class SubscribeDto {
  @ApiProperty({ type: String, maxLength: 1024, description: "Push service endpoint; only the browsers' push services are accepted" })
  @IsString()
  @MinLength(8)
  @MaxLength(1024)
  endpoint!: string;

  @ApiProperty({ type: PushKeysDto })
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys!: PushKeysDto;
}

export class PushTargetDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, enum: ["webpush", "apns", "fcm", "expo"] }) kind!: "webpush" | "apns" | "fcm" | "expo";
  @ApiProperty({ type: String, description: "e.g. \"Safari · iPhone\"; may be empty" }) label!: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastSuccessAt!: string | null;
  @ApiProperty({ type: Boolean, description: "The last sends failed; the server keeps trying with a backoff" }) failing!: boolean;
  @ApiProperty({ type: Boolean, description: "Made with an older server key: the device must subscribe again (the app does it when opened)" }) stale!: boolean;
}

export class PushTargetListDto {
  @ApiProperty({ type: [PushTargetDto] }) items!: PushTargetDto[];
}

export class PushTargetIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}
