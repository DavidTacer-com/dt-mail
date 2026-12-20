import { sql, type Kysely } from "kysely";

// TASK-073 (ADR-087): own key for an OpenAI-compatible endpoint. Expand-only. Never edit after merge.
// - `ai_settings.provider` also allows 'openai' (the check is widened; every existing row stays 'anthropic').
// - `base_url`: the endpoint's API prefix a user typed (e.g. https://api.openai.com/v1); null = the default. Names only,
//   never an address: the api checks the host on every call (SSRF guard).
// - `model_fast` / `model_smart`: model ids for the two model classes; null = the configured default.
//   All three are only set on rows with provider 'openai'.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table ai_settings drop constraint ai_settings_provider_check`.execute(db);
  await sql`alter table ai_settings add constraint ai_settings_provider_check check (provider in ('anthropic', 'openai'))`.execute(db);
  await sql`
    alter table ai_settings
      add column base_url text check (length(base_url) between 8 and 300),
      add column model_fast text check (length(model_fast) between 1 and 100),
      add column model_smart text check (length(model_smart) between 1 and 100),
      add constraint ai_settings_openai_fields check (provider = 'openai' or (base_url is null and model_fast is null and model_smart is null))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Rows that used an OpenAI-compatible key fall back to Anthropic; their key is then refused there (ai_key_invalid).
  await sql`alter table ai_settings drop constraint ai_settings_openai_fields`.execute(db);
  await sql`alter table ai_settings drop column base_url, drop column model_fast, drop column model_smart`.execute(db);
  await sql`update ai_settings set provider = 'anthropic' where provider <> 'anthropic'`.execute(db);
  await sql`alter table ai_settings drop constraint ai_settings_provider_check`.execute(db);
  await sql`alter table ai_settings add constraint ai_settings_provider_check check (provider in ('anthropic'))`.execute(db);
}
