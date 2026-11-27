import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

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
  @ApiProperty({ type: String, enum: ["active", "auth_failed"] }) status!: "active" | "auth_failed";
  @ApiProperty({ type: Boolean }) primary!: boolean;
}

export class MeDto {
  @ApiProperty({ type: String, format: "uuid" }) userId!: string;
  @ApiProperty({ type: String, format: "uuid" }) tenantId!: string;
  @ApiProperty({ type: String, enum: ["sl", "en"] }) locale!: "sl" | "en";
  @ApiProperty({ type: String, nullable: true, description: "CSRF token of this cookie session (null for other auth)" }) csrfToken!: string | null;
  @ApiProperty({ type: () => [MeMailboxDto] }) mailboxes!: MeMailboxDto[];
}
