import { Module } from "@nestjs/common";
import { AnnouncementsController } from "./announcements.controller.js";

/** `/announcements/*` (TASK-052). */
@Module({ controllers: [AnnouncementsController] })
export class AnnouncementsModule {}
