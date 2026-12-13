import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsISO8601, IsOptional, Matches, Max, Min } from "class-validator";

export class SendDraftDto {
  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 30, description: "Undo window in seconds; DELETE /outbox/:id cancels until it ends. Give this or sendAt." })
  // No @Type: a JSON body carries a number; "" or true must not become 0 or 1.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  undoSeconds?: number;

  @ApiPropertyOptional({ type: String, format: "date-time", description: "Scheduled send (TASK-065): when to send, at most 365 days ahead (a time up to 60 s past sends at once). Give this or undoSeconds." })
  @IsOptional()
  @IsISO8601({ strict: true })
  sendAt?: string;
}

export class RescheduleDto {
  @ApiProperty({ type: String, format: "date-time", description: "The new time, at most 365 days ahead" })
  @IsISO8601({ strict: true })
  sendAt!: string;
}

export class ScheduledAddrDto {
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String }) address!: string;
}

/** One row of Načrtovano (TASK-065). */
export class ScheduledSendDto {
  @ApiProperty({ type: String, format: "uuid", description: "The outbox row (PATCH/DELETE /outbox/:id)" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) draftId!: string;
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String, enum: ["scheduled", "sending", "failed"] }) state!: "scheduled" | "sending" | "failed";
  @ApiProperty({ type: String, format: "date-time" }) sendAt!: string;
  @ApiProperty({ type: String, nullable: true, description: "Why it failed (a code, e.g. smtp_auth)" }) errorCode!: string | null;
  @ApiProperty({ type: String }) subject!: string;
  @ApiProperty({ type: [ScheduledAddrDto], description: "The first recipients (To, Cc, Bcc), at most 3" }) to!: ScheduledAddrDto[];
  @ApiProperty({ type: Number, description: "All recipients" }) recipients!: number;
}

export class ScheduledSendListDto {
  @ApiProperty({ type: [ScheduledSendDto] }) items!: ScheduledSendDto[];
}

export class SendResultDto {
  @ApiProperty({ type: String, format: "uuid" }) outboxId!: string;
  @ApiProperty({ type: String, format: "date-time" }) sendAt!: string;
}

export class OutboxIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  id!: string;
}

export class OutboxDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) draftId!: string;
  @ApiProperty({ type: String, enum: ["scheduled", "sending", "sent", "failed", "cancelled"] }) state!: "scheduled" | "sending" | "sent" | "failed" | "cancelled";
  @ApiProperty({ type: String, format: "date-time" }) sendAt!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) sentAt!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Why it failed (a code, e.g. smtp_rejected)" }) errorCode!: string | null;
}
