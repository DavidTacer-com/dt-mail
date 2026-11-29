import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

export class SignInDto {
  @ApiProperty({ type: String, maxLength: 320, example: "ana@example.com" })
  @IsString()
  @MinLength(3)
  @MaxLength(320)
  email!: string;

  @ApiProperty({ type: String, maxLength: 1024, description: "The mailbox password; DT Mail has no password of its own" })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;

  @ApiPropertyOptional({ type: String, maxLength: 100, description: "Shown in the device list; default \"Web browser\"" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  deviceName?: string;
}

export class SignInResponseDto {
  @ApiProperty({ type: String, format: "uuid" }) userId!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: Boolean, description: "True on the first sign-in of this mailbox (account created)" }) created!: boolean;
  @ApiProperty({ type: String, description: "Send as X-CSRF-Token on every mutating request of this session" }) csrfToken!: string;
}

export class MeMailboxDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) address!: string;
  @ApiProperty({ type: String, enum: ["active", "auth_failed"], description: "A mailbox being removed is not listed" }) status!: "active" | "auth_failed";
  @ApiProperty({ type: Boolean }) primary!: boolean;
}

export class MeUserDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, nullable: true, description: "Display name of the primary mailbox" }) name!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Address of the primary mailbox" }) email!: string | null;
  @ApiProperty({ type: String, enum: ["sl", "en"] }) locale!: "sl" | "en";
}

export class TenantThemeDto {
  @ApiProperty({ type: String, nullable: true, description: "https URL or a path on this host" }) logoUrl!: string | null;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" }, description: "Design token overrides (name → CSS value)" })
  tokens!: Record<string, string>;
}

export class MeTenantDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: () => TenantThemeDto }) theme!: TenantThemeDto;
}

export class MeDto {
  @ApiProperty({ type: () => MeUserDto }) user!: MeUserDto;
  @ApiProperty({ type: () => MeTenantDto }) tenant!: MeTenantDto;
  @ApiProperty({ type: String, format: "uuid" }) userId!: string;
  @ApiProperty({ type: String, format: "uuid" }) tenantId!: string;
  @ApiProperty({ type: String, enum: ["sl", "en"] }) locale!: "sl" | "en";
  @ApiProperty({ type: String, nullable: true, description: "CSRF token of this cookie session (null for other auth)" }) csrfToken!: string | null;
  @ApiProperty({ type: () => [MeMailboxDto] }) mailboxes!: MeMailboxDto[];
}

export const NATIVE_PLATFORMS = ["ios", "android", "macos", "windows", "linux", "other"] as const;
export type NativePlatform = (typeof NATIVE_PLATFORMS)[number];

export class NativeSignInDto extends SignInDto {
  @ApiProperty({ type: String, enum: NATIVE_PLATFORMS })
  @IsIn(NATIVE_PLATFORMS)
  platform!: NativePlatform;
}

export class TokenPairDto {
  @ApiProperty({ type: String, description: "Send as Authorization: Bearer <token>" }) accessToken!: string;
  @ApiProperty({ type: String, format: "date-time" }) accessExpiresAt!: string;
  @ApiProperty({ type: String, description: "One use: POST /auth/refresh returns a new pair; reusing an old one revokes the device" }) refreshToken!: string;
  @ApiProperty({ type: String, format: "date-time" }) refreshExpiresAt!: string;
}

export class NativeSignInResponseDto extends TokenPairDto {
  @ApiProperty({ type: String, format: "uuid" }) userId!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String, format: "uuid" }) deviceId!: string;
  @ApiProperty({ type: Boolean }) created!: boolean;
}

export class RefreshDto {
  @ApiProperty({ type: String })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  refreshToken!: string;
}

export class DeviceDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String, enum: ["web", ...NATIVE_PLATFORMS] }) platform!: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) lastSeenAt!: string;
  @ApiProperty({ type: Boolean, description: "The device of this request" }) current!: boolean;
}

export class DeviceListDto {
  @ApiProperty({ type: () => [DeviceDto] }) items!: DeviceDto[];
}

export class DeviceIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  id!: string;
}
