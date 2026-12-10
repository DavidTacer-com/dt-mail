import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, Matches } from "class-validator";
import { OAUTH_SCOPES } from "@dt-mail/core";

// The consent page and "Povezane aplikacije" (TASK-042-1, ADR-068). The OAuth protocol endpoints themselves are not in
// the OpenAPI document: they speak RFC 6749/7591/7009, not the app's error format.

export class OauthRequestIdParam {
  @ApiProperty({ type: String, description: "Opaque id from the consent URL (`/oauth/consent?r=`)" })
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  id!: string;
}

export class OauthRequestDto {
  @ApiProperty({ type: String, nullable: true, description: "Self-declared by the client, never verified by DT Mail; null when it gave none" })
  clientName!: string | null;
  @ApiProperty({ type: String, enum: ["dcr", "cimd"], description: "dcr: registered by the client itself; cimd: described by a document at its own URL" })
  kind!: "dcr" | "cimd";
  @ApiProperty({ type: String, format: "date-time", description: "When DT Mail first saw this client" })
  clientRegisteredAt!: string;
  @ApiProperty({ type: String, description: "Host the browser returns to after the decision; show it prominently" })
  redirectHost!: string;
  @ApiProperty({ type: Boolean, description: "Every redirect URI of the client is a loopback address (a program on this computer)" })
  loopbackOnly!: boolean;
  @ApiProperty({ type: String, isArray: true, enum: OAUTH_SCOPES, description: "Requested scopes; mail.read is always among them" })
  scopes!: string[];
  @ApiProperty({ type: Number, description: "The caller's mailboxes the app would see" })
  mailboxCount!: number;
  @ApiProperty({ type: String, format: "date-time" })
  expiresAt!: string;
}

export class OauthDecisionDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  approve!: boolean;

  @ApiProperty({ type: String, isArray: true, enum: OAUTH_SCOPES, required: false, description: "Approved subset of the requested scopes (default all); mail.read is always kept" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(OAUTH_SCOPES.length)
  @IsIn(OAUTH_SCOPES, { each: true })
  scopes?: string[];
}

export class OauthDecisionResponseDto {
  @ApiProperty({ type: String, description: "Where the page sends the browser next (the client's redirect URI with code or error)" })
  redirectTo!: string;
}

export class ConnectedAppDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, nullable: true, description: "Self-declared name, not verified" }) clientName!: string | null;
  @ApiProperty({ type: String }) redirectHost!: string;
  @ApiProperty({ type: String, isArray: true, enum: OAUTH_SCOPES }) scopes!: string[];
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastUsedAt!: string | null;
}

export class ConnectedAppListDto {
  @ApiProperty({ type: () => [ConnectedAppDto] }) items!: ConnectedAppDto[];
  @ApiProperty({ type: String, description: "The MCP connector URL to paste into an AI client" }) connectorUrl!: string;
  @ApiProperty({ type: Boolean, description: "Account switch: apps holding mail.send may send (default off, ADR-076)" }) sendEnabled!: boolean;
}

export class AppSendSettingDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  enabled!: boolean;
}

export class ConnectedAppScopeParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  id!: string;
  @ApiProperty({ type: String, enum: OAUTH_SCOPES.filter((s) => s !== "mail.read") })
  @IsIn(OAUTH_SCOPES.filter((s) => s !== "mail.read"))
  scope!: string;
}

export class AppSendDto {
  @ApiProperty({ type: String, format: "uuid", description: "Cancel with DELETE /outbox/{id}" }) outboxId!: string;
  @ApiProperty({ type: String, format: "uuid" }) draftId!: string;
  @ApiProperty({ type: String, format: "uuid" }) grantId!: string;
  @ApiProperty({ type: String, nullable: true, description: "Self-declared app name, not verified" }) clientName!: string | null;
  @ApiProperty({ type: String }) subject!: string;
  @ApiProperty({ type: Number }) recipients!: number;
  @ApiProperty({ type: String, isArray: true, description: "Recipients new to the user (never written to, not in the answered message)" }) newRecipients!: string[];
  @ApiProperty({ type: String, format: "date-time" }) sendAt!: string;
}

export class AppSendListDto {
  @ApiProperty({ type: () => [AppSendDto] }) items!: AppSendDto[];
}

export class ConnectedAppIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  id!: string;
}
