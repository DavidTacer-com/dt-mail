import { ApiProperty } from "@nestjs/swagger";
import { IsIn, IsInt, Max, Min } from "class-validator";
import { INVITATION_METHODS, PARTSTATS, REPLY_PARTSTATS, type InvitationMethod, type Partstat, type ReplyPartstat } from "@dt-mail/core";
import { AddrDto } from "../mail/mail.dto.js";

// Meeting invitations (TASK-063, ADR-081). Everything here is read from the mail's calendar part: untrusted text.

export class InvitationTimeDto {
  @ApiProperty({ type: Boolean, description: "A date without time (all-day event)" }) allDay!: boolean;
  @ApiProperty({ type: String, nullable: true, description: "The instant (ISO, UTC) when the zone is known; null for all-day and for floating or unknown-zone times" })
  at!: string | null;
  @ApiProperty({ type: String, description: "The wall time as written in the invitation, `YYYY-MM-DDTHH:MM:SS` (all-day: time 00:00:00)" }) local!: string;
  @ApiProperty({ type: String, nullable: true, description: "The invitation's zone name (TZID) as written; null for UTC, floating and all-day" }) timeZone!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "The IANA zone it resolved to, when it did" }) iana!: string | null;
}

export class RecurrenceDto {
  @ApiProperty({ type: String, enum: ["simple", "complex"], description: "complex: say only that it repeats" }) kind!: "simple" | "complex";
  @ApiProperty({ type: String, enum: ["daily", "weekly", "monthly", "yearly"], nullable: true }) freq!: "daily" | "weekly" | "monthly" | "yearly" | null;
  @ApiProperty({ type: "integer", description: "Every n days/weeks/…; 1 when complex" }) interval!: number;
  @ApiProperty({ type: [String], enum: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"], description: "Weekly only; Monday first" }) byDay!: string[];
  @ApiProperty({ type: "integer", nullable: true }) count!: number | null;
  @ApiProperty({ type: String, nullable: true, description: "Last date, YYYY-MM-DD" }) until!: string | null;
}

export class InvitationAnswerDto extends AddrDto {
  @ApiProperty({ type: String, enum: PARTSTATS }) partstat!: Partstat;
}

export class InvitationResponseDto {
  @ApiProperty({ type: String, enum: REPLY_PARTSTATS }) partstat!: ReplyPartstat;
  @ApiProperty({
    type: String,
    enum: ["scheduled", "sending", "sent", "invitation"],
    description: "scheduled: in the undo window; sending/sent: on its way or sent from DT Mail; invitation: the answer the organizer's latest invitation records (given elsewhere)",
  })
  state!: "scheduled" | "sending" | "sent" | "invitation";
  @ApiProperty({ type: String, format: "uuid", nullable: true, description: "The send carrying it (undo with DELETE /outbox/{id} while scheduled)" }) outboxId!: string | null;
}

export class RespondAsDto {
  @ApiProperty({ type: String, format: "uuid" }) mailboxId!: string;
  @ApiProperty({ type: String }) address!: string;
}

export class InvitationDto {
  @ApiProperty({ type: String, enum: INVITATION_METHODS, description: "iTIP method; OTHER for anything but REQUEST, CANCEL, REPLY and PUBLISH" }) method!: InvitationMethod;
  @ApiProperty({ type: String, format: "uuid", description: "The calendar attachment (download it for \"Add to calendar\")" }) attachmentId!: string;
  @ApiProperty({ type: String, nullable: true }) summary!: string | null;
  @ApiProperty({ type: String, nullable: true }) location!: string | null;
  @ApiProperty({ type: () => InvitationTimeDto }) start!: InvitationTimeDto;
  @ApiProperty({ type: () => InvitationTimeDto, description: "Exclusive end (all-day: the day after the last day)" }) end!: InvitationTimeDto;
  @ApiProperty({ type: Boolean, description: "METHOD:CANCEL or STATUS:CANCELLED" }) cancelled!: boolean;
  @ApiProperty({ type: () => AddrDto, nullable: true }) organizer!: AddrDto | null;
  @ApiProperty({ type: "integer", description: "People invited (rooms and resources not counted)" }) attendeeCount!: number;
  @ApiProperty({ type: () => RecurrenceDto, nullable: true }) recurrence!: RecurrenceDto | null;
  @ApiProperty({ type: Boolean, description: "One occurrence of a series" }) occurrence!: boolean;
  @ApiProperty({ type: () => [InvitationAnswerDto], description: "METHOD:REPLY: who answered what (at most 50); else empty" }) answers!: InvitationAnswerDto[];
  @ApiProperty({
    type: Boolean,
    description: "Accept / Tentative / Decline are offered: a REQUEST, not cancelled, with an organizer that is not the user, inviting one of the user's mailboxes with RSVP=TRUE",
  })
  canRespond!: boolean;
  @ApiProperty({ type: () => RespondAsDto, nullable: true, description: "The invited mailbox the answer is sent from" }) respondAs!: RespondAsDto | null;
  @ApiProperty({ type: () => InvitationResponseDto, nullable: true, description: "The user's current answer" }) response!: InvitationResponseDto | null;
}

export class RespondDto {
  @ApiProperty({ type: String, enum: REPLY_PARTSTATS }) @IsIn(REPLY_PARTSTATS) partstat!: ReplyPartstat;
  @ApiProperty({ type: "integer", minimum: 0, maximum: 30, description: "Undo window in seconds, as for a send" })
  @IsInt()
  @Min(0)
  @Max(30)
  undoSeconds!: number;
}

export class RespondResultDto {
  @ApiProperty({ type: String, format: "uuid" }) outboxId!: string;
  @ApiProperty({ type: String, format: "date-time" }) sendAt!: string;
  @ApiProperty({ type: String, enum: REPLY_PARTSTATS }) partstat!: ReplyPartstat;
}
