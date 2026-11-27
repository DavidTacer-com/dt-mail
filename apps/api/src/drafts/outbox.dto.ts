import { ApiProperty } from "@nestjs/swagger";
import { IsInt, Matches, Max, Min } from "class-validator";

export class SendDraftDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: 30, description: "Undo window in seconds; DELETE /outbox/:id cancels until it ends" })
  // No @Type: a JSON body carries a number; "" or true must not become 0 or 1.
  @IsInt()
  @Min(0)
  @Max(30)
  undoSeconds!: number;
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
