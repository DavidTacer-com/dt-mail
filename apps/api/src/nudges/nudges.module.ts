import { Module } from "@nestjs/common";
import { NudgesController } from "./nudges.controller.js";

/** `/nudges/*` (TASK-064). */
@Module({ controllers: [NudgesController] })
export class NudgesModule {}
