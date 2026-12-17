import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountController } from "./account.controller.js";
import { MailboxesController } from "./mailboxes.controller.js";
import { defaultServerGuard, MailboxesService, SERVER_GUARD } from "./mailboxes.service.js";
import { SignaturesService } from "./signatures.service.js";
import { SYNC_NOW_WINDOW, SYNC_NOW_WINDOW_MS, SyncNowService } from "./sync-now.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AccountController, MailboxesController],
  providers: [MailboxesService, SignaturesService, SyncNowService, { provide: SYNC_NOW_WINDOW, useValue: SYNC_NOW_WINDOW_MS }, { provide: SERVER_GUARD, useFactory: defaultServerGuard }],
  // TASK-042 (MCP) sets signatures through the same service.
  exports: [SignaturesService],
})
export class AccountModule {}
