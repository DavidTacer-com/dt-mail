import { Module } from "@nestjs/common";
import { AccountModule } from "../account/account.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { DraftsModule } from "../drafts/drafts.module.js";
import { OauthModule } from "../oauth/oauth.module.js";
import { McpController } from "./mcp.controller.js";

/** The MCP endpoint `/api/mcp` (TASK-042-2, ADR-068). */
@Module({ imports: [AuthModule, OauthModule, DraftsModule, AccountModule], controllers: [McpController] })
export class McpModule {}
