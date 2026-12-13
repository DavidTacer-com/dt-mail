import { Module } from "@nestjs/common";
import { BlockedSendersController, RulesController } from "./rules.controller.js";
import { RulesService } from "./rules.service.js";

/** `/rules`, `/blocked-senders` (TASK-060). */
@Module({ controllers: [RulesController, BlockedSendersController], providers: [RulesService] })
export class RulesModule {}
