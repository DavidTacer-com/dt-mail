import { Module } from "@nestjs/common";
import type { Database, Kysely } from "@dt-mail/db";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { DB } from "../db/db.module.js";
import { loadAiConfig, type AiConfig } from "./ai.config.js";
import { AiController } from "./ai.controller.js";
import { AssistController } from "./assist.controller.js";
import { AssistantController } from "./assistant.controller.js";
import { DraftsModule } from "../drafts/drafts.module.js";
import { AnthropicProvider } from "./anthropic.provider.js";
import { AiGateway } from "./gateway.js";
import { lazyManagedKey, MANAGED_KEY, type ManagedKeyRef } from "./managed-key.js";
import { AI_OPENAI, openAiEndpoints, type OpenAiEndpoints } from "./openai-endpoint.js";
import { AI_PROVIDER, type AiProvider } from "./provider.js";

export const AI_CONFIG = Symbol("AI_CONFIG");

const reportKey = (reason: string) => console.error(JSON.stringify({ level: "error", event: "ai_managed_key_invalid", error: reason }));

/** The AI gateway (TASK-026). Features inject `AiGateway`; nothing else calls a provider. `/ai/*`: TASK-026-2. */
@Module({
  imports: [DraftsModule],
  controllers: [AiController, AssistController, AssistantController],
  providers: [
    { provide: AI_CONFIG, useFactory: () => loadAiConfig() },
    { provide: AI_PROVIDER, useFactory: () => new AnthropicProvider() },
    // Own keys on OpenAI-compatible endpoints (TASK-073): every call through the SSRF guard.
    { provide: AI_OPENAI, useFactory: () => openAiEndpoints() },
    { provide: MANAGED_KEY, useFactory: () => lazyManagedKey(process.env, reportKey) },
    {
      provide: AiGateway,
      inject: [DB, VAULT, AI_PROVIDER, MANAGED_KEY, AI_CONFIG, AI_OPENAI],
      useFactory: (db: Kysely<Database>, vault: VaultRef, provider: AiProvider, key: ManagedKeyRef, config: AiConfig, openai: OpenAiEndpoints) => new AiGateway(db, vault, provider, key, config, openai),
    },
  ],
  exports: [AiGateway],
})
export class AiModule {}
