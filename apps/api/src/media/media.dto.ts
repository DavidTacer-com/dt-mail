import { ApiProperty } from "@nestjs/swagger";
import { IsIn, IsString, Matches, MaxLength } from "class-validator";

export class ImageTokenParam {
  @ApiProperty({ type: String, description: "Capability token from a signed image URL" })
  @IsString()
  @MaxLength(4096)
  token!: string;
}

export class AttachmentIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  id!: string;
}

export class AttachmentContentQueryDto {
  @ApiProperty({ type: String, enum: ["inline", "attachment"], description: "Must equal the disposition the token was signed for" })
  @IsIn(["inline", "attachment"])
  disposition!: "inline" | "attachment";

  @ApiProperty({ type: String, description: "Capability token from a signed attachment URL" })
  @IsString()
  @MaxLength(4096)
  t!: string;
}
