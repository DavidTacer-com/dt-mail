import { Module } from "@nestjs/common";
import { REALTIME_DEFAULTS, REALTIME_OPTIONS, RealtimeHub } from "./realtime.hub.js";
import { SyncEventsController } from "./sync-events.controller.js";
import { SyncController } from "./sync.controller.js";

@Module({
  controllers: [SyncController, SyncEventsController],
  providers: [{ provide: REALTIME_OPTIONS, useValue: REALTIME_DEFAULTS }, RealtimeHub],
})
export class SyncModule {}
