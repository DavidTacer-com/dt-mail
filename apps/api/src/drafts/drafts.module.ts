import { Module } from "@nestjs/common";
import { DraftsController, ForwardController } from "./drafts.controller.js";
import { DraftsService } from "./drafts.service.js";
import { OutboxController } from "./outbox.controller.js";
import { OutboxService } from "./outbox.service.js";
import { UploadsController } from "./uploads.controller.js";

@Module({ controllers: [DraftsController, ForwardController, UploadsController, OutboxController], providers: [DraftsService, OutboxService], exports: [DraftsService, OutboxService] })
export class DraftsModule {}
