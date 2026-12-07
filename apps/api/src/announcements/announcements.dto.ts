import { ApiProperty } from "@nestjs/swagger";
import { Matches } from "class-validator";

/** A short slug the web code gives an announcement (`holiday-2026`); the api only stores it. */
export const ANNOUNCEMENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** One user can hold this many dismissals; an unbounded id space must not become unbounded rows (the web has a handful). */
export const MAX_DISMISSALS = 200;

export class DismissedAnnouncementsDto {
  @ApiProperty({ type: [String], description: "Ids of the announcements this user closed, oldest first" })
  ids!: string[];
}

export class AnnouncementIdParam {
  @ApiProperty({ type: String, pattern: ANNOUNCEMENT_ID.source, example: "holiday-2026" })
  @Matches(ANNOUNCEMENT_ID)
  id!: string;
}
