import { Module } from "@nestjs/common";
import { openFolderSession, OPEN_FOLDER_SESSION } from "./folder-imap.js";
import { FoldersController } from "./folders.controller.js";
import { FoldersService } from "./folders.service.js";

/** `POST /folders`, `PATCH|DELETE /folders/:id` (TASK-067). `GET /folders` stays in the account module. */
@Module({ controllers: [FoldersController], providers: [FoldersService, { provide: OPEN_FOLDER_SESSION, useValue: openFolderSession }] })
export class FoldersModule {}
