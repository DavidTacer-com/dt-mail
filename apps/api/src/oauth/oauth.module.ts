import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CIMD_FETCHER, defaultCimdFetcher } from "./cimd.js";
import { ConnectedAppsController, OauthProtocolController } from "./oauth.controller.js";
import { OauthService } from "./oauth.service.js";

/** The MCP endpoint's authorization server and the connected-apps list (TASK-042-1, ADR-068). */
@Module({
  imports: [AuthModule],
  controllers: [OauthProtocolController, ConnectedAppsController],
  providers: [OauthService, { provide: CIMD_FETCHER, useValue: defaultCimdFetcher }],
  exports: [OauthService],
})
export class OauthModule {}
