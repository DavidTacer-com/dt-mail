import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, Matches, MaxLength } from "class-validator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CreateFolderDto {
  @ApiProperty({ type: String, format: "uuid", description: "The mailbox the folder is created in" })
  @Matches(UUID)
  mailboxId!: string;

  @ApiProperty({ type: String, maxLength: 400, description: "One name (outer spaces are removed); never the server's hierarchy delimiter" })
  @IsString()
  @MaxLength(400)
  name!: string;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true, description: "A user folder of the same mailbox to create it in; top level without" })
  @IsOptional()
  @Matches(UUID)
  parentId?: string | null;
}

export class RenameFolderDto {
  @ApiProperty({ type: String, maxLength: 400, description: "The new name; the folder stays where it is" })
  @IsString()
  @MaxLength(400)
  name!: string;
}

export class FolderIdParam {
  @ApiProperty({ type: String, format: "uuid" })
  @Matches(UUID)
  id!: string;
}

export class DeletedFolderDto {
  @ApiProperty({ type: "integer", minimum: 0, description: "Rules that moved mail into the folder, now turned off" }) disabledRules!: number;
}
