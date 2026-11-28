import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountController } from "./account.controller.js";
import { MailboxesController } from "./mailboxes.controller.js";
import { defaultServerGuard, MailboxesService, SERVER_GUARD } from "./mailboxes.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AccountController, MailboxesController],
  providers: [MailboxesService, { provide: SERVER_GUARD, useFactory: defaultServerGuard }],
})
export class AccountModule {}
