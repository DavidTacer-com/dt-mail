import { Module } from "@nestjs/common";
import { PushController } from "./push.controller.js";
import { lazyVapid, VAPID } from "./vapid.provider.js";

/** `/push/*` (TASK-022-2). */
@Module({ controllers: [PushController], providers: [{ provide: VAPID, useFactory: () => lazyVapid() }] })
export class PushModule {}
