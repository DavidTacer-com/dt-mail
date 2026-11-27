import { Module } from "@nestjs/common";
import { DraftsController } from "./drafts.controller.js";
import { DraftsService } from "./drafts.service.js";
import { UploadsController } from "./uploads.controller.js";

@Module({ controllers: [DraftsController, UploadsController], providers: [DraftsService] })
export class DraftsModule {}
