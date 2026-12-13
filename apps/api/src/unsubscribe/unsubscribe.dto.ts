import { ApiProperty } from "@nestjs/swagger";
import type { UnsubscribeVia } from "@dt-mail/db";

const METHODS = ["one_click", "mailto", "link"] as const;

/** How a received message can be unsubscribed from (List-Unsubscribe, TASK-061, ADR-080). */
export class UnsubscribeDto {
  @ApiProperty({
    enum: METHODS,
    enumName: "UnsubscribeMethod",
    description: "one_click: the server POSTs to the sender (RFC 8058); mailto: the server sends an unsubscribe mail from this mailbox; link: the client opens `url` in a new tab and then records it",
  })
  method!: UnsubscribeVia;
  @ApiProperty({ type: String, nullable: true, description: "The sender's https unsubscribe page; only for `link`" }) url!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Where the unsubscribe mail goes; only for `mailto`" }) address!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "When the user unsubscribed from this message; null: not yet" }) unsubscribedAt!: string | null;
  @ApiProperty({ enum: METHODS, enumName: "UnsubscribeMethod", nullable: true }) unsubscribedVia!: UnsubscribeVia | null;
}

export class UnsubscribeResultDto {
  @ApiProperty({ enum: METHODS, enumName: "UnsubscribeMethod" }) via!: UnsubscribeVia;
  @ApiProperty({ type: String, format: "date-time" }) unsubscribedAt!: string;
}
