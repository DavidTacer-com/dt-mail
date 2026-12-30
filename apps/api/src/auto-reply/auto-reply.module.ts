import { Module } from "@nestjs/common";
import { AutoReplyController } from "./auto-reply.controller.js";

/** `/auto-reply` (TASK-083). */
@Module({ controllers: [AutoReplyController] })
export class AutoReplyModule {}
