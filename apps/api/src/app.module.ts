import { Module } from "@nestjs/common";
import { AnnouncementsModule } from "./announcements/announcements.module.js";
import { AiModule } from "./ai/ai.module.js";
import { AccountModule } from "./account/account.module.js";
import { AutoReplyModule } from "./auto-reply/auto-reply.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { VaultModule } from "./auth/vault.provider.js";
import { CapabilityModule } from "./capability/capability-urls.js";
import { DbModule } from "./db/db.module.js";
import { DraftsModule } from "./drafts/drafts.module.js";
import { FoldersModule } from "./folders/folders.module.js";
import { HealthModule } from "./health/health.module.js";
import { IdempotencyModule } from "./idempotency/idempotency.module.js";
import { InvitationsModule } from "./invitations/invitations.module.js";
import { MailModule } from "./mail/mail.module.js";
import { MediaModule } from "./media/media.module.js";
import { McpModule } from "./mcp/mcp.module.js";
import { NudgesModule } from "./nudges/nudges.module.js";
import { OauthModule } from "./oauth/oauth.module.js";
import { ContactsModule } from "./contacts/contacts.module.js";
import { PushModule } from "./push/push.module.js";
import { RulesModule } from "./rules/rules.module.js";
import { SearchModule } from "./search/search.module.js";
import { SyncModule } from "./sync/sync.module.js";
import { UnsubscribeModule } from "./unsubscribe/unsubscribe.module.js";

@Module({ imports: [DbModule, VaultModule, AuthModule, CapabilityModule, IdempotencyModule, HealthModule, SyncModule, AccountModule, MediaModule, MailModule, SearchModule, ContactsModule, PushModule, DraftsModule, InvitationsModule, AiModule, OauthModule, McpModule, AnnouncementsModule, NudgesModule, UnsubscribeModule, RulesModule, FoldersModule, AutoReplyModule] })
export class AppModule {}
