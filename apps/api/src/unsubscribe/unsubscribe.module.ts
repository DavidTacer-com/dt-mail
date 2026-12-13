import { Module } from "@nestjs/common";
import { DraftsModule } from "../drafts/drafts.module.js";
import { ONE_CLICK_POLICY, oneClickPolicy } from "./one-click.js";
import { UnsubscribeController } from "./unsubscribe.controller.js";
import { UnsubscribeService } from "./unsubscribe.service.js";

/** One-click unsubscribe (TASK-061, ADR-080). */
@Module({ imports: [DraftsModule], controllers: [UnsubscribeController], providers: [UnsubscribeService, { provide: ONE_CLICK_POLICY, useValue: oneClickPolicy }] })
export class UnsubscribeModule {}
