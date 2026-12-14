import { Body, Controller, Delete, Header, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { assertJson, assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { FolderDto } from "../account/account.dto.js";
import { ApiErrors } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { CreateFolderDto, DeletedFolderDto, FolderIdParam, RenameFolderDto } from "./folders.dto.js";
import { FoldersService } from "./folders.service.js";

const write = (req: HttpRequest, json = true) => {
  if (json) assertJson(req);
  assertSameOrigin(req, "Cross-site request refused");
};

/**
 * Folder management (TASK-067, ADR-084): user folders are created, renamed and deleted on the IMAP server at once, then
 * in the cache. Role folders (Inbox, Sent, Drafts, Trash, Junk, Archive) are never changed. Errors: 400
 * `validation_failed` (`name`: blank, too_long, delimiter, invalid_character, reserved; `parentId`: unknown), 409
 * `conflict` with `details[0].issue` folder_exists, folder_protected, parent_protected, no_hierarchy, folder_gone,
 * folder_not_empty, folder_has_subfolders or refused (the server said no), 503 `unavailable` (mailbox paused, server
 * unreachable). A list (`GET /folders`) marks the folders this takes with `manageable`.
 */
@ApiTags("folders")
@ApiAuth()
@Controller("folders")
export class FoldersController {
  constructor(@Inject(FoldersService) private readonly folders: FoldersService) {}

  /** A user folder, at the top level or inside a user folder of the same mailbox; subscribed. */
  @Post()
  @Header("Cache-Control", "no-store")
  @ApiCreatedResponse({ type: FolderDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict", "rate_limited", "unavailable")
  create(@CurrentPrincipal() p: Principal, @Body() body: CreateFolderDto, @Req() req: HttpRequest): Promise<FolderDto> {
    write(req);
    return this.folders.create(p, body);
  }

  /** A new name in the same place; the folder keeps its id, mail, rules and subfolders. */
  @Patch(":id")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: FolderDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict", "rate_limited", "unavailable")
  rename(@CurrentPrincipal() p: Principal, @Param() params: FolderIdParam, @Body() body: RenameFolderDto, @Req() req: HttpRequest): Promise<FolderDto> {
    write(req);
    return this.folders.rename(p, params.id, body.name);
  }

  /** Deletes an empty user folder without subfolders; rules that moved mail into it are turned off. */
  @Delete(":id")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: DeletedFolderDto })
  @ApiErrors("validation_failed", "unauthenticated", "forbidden", "not_found", "conflict", "rate_limited", "unavailable")
  remove(@CurrentPrincipal() p: Principal, @Param() params: FolderIdParam, @Req() req: HttpRequest): Promise<DeletedFolderDto> {
    write(req, false);
    return this.folders.remove(p, params.id);
  }
}
