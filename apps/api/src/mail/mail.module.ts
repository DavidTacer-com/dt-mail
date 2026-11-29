import { Module } from "@nestjs/common";
import { MailActions } from "./actions.service.js";
import { MessagesController } from "./messages.controller.js";
import { ThreadsController } from "./threads.controller.js";
import { TrashController } from "./trash.controller.js";

/** Thread and message endpoints over the sync engine's tables (TASK-031). */
@Module({ controllers: [ThreadsController, MessagesController, TrashController], providers: [MailActions] })
export class MailModule {}
