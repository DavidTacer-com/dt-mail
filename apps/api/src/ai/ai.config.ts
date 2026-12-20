// AI gateway configuration (TASK-026, ADR-059). Model ids, quota and limits come from the environment, so a model can
// change without a release; the defaults below are the only place a model id is written. Features name a class only.

export type ModelClass = "fast" | "smart";
export type Effort = "low" | "medium" | "high";

export interface ModelChoice {
  model: string;
  effort: Effort;
  /** Server-side refusal fallback of the Messages API (`fallbacks: "default"`); not offered for every model. */
  serverFallback: boolean;
}

export interface AiConfig {
  classes: Record<ModelClass, ModelChoice>;
  /** Own key on an OpenAI-compatible endpoint (TASK-073): model ids per class unless the user set their own. */
  openaiModels: Record<ModelClass, string>;
  /** Managed plan: tokens (input + output) per user per calendar month (UTC) unless a settings row overrides it. */
  managedMonthlyTokens: number;
  /** Characters of instructions + data + prompt per call; more is refused before any provider call. */
  maxInputChars: number;
  /** Upper bound of `max_tokens` a feature may ask for. */
  maxOutputTokens: number;
  /** Model calls per user per minute (all modes). */
  callsPerMinute: number;
  /** Key checks (save, test) per user per hour. */
  keyChecksPerHour: number;
  /** A provider call that has not finished by then is aborted. */
  timeoutMs: number;
  /** The assistant's tool loop (TASK-029): model calls per turn (the last one may not call tools) and tokens per turn. */
  assistantMaxSteps: number;
  assistantMaxTurnTokens: number;
}

export const DEFAULT_MODELS: Record<ModelClass, string> = { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" };
/** OpenAI API defaults (TASK-073, ADR-087): the efficient and the balanced model of the current family. */
export const DEFAULT_OPENAI_MODELS: Record<ModelClass, string> = { fast: "gpt-5.6-luna", smart: "gpt-5.6-terra" };

/** A model id on an OpenAI-compatible endpoint: other hosts use `vendor/model`, `model:tag` or capitals. */
export const OPENAI_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;

const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{1,99}$/;
const EFFORTS: readonly Effort[] = ["low", "medium", "high"];

export class AiConfigError extends Error {
  override name = "AiConfigError";
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new AiConfigError(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

function choice(env: NodeJS.ProcessEnv, cls: ModelClass, effort: Effort, serverFallback: boolean): ModelChoice {
  const upper = cls.toUpperCase();
  const model = env[`DT_AI_MODEL_${upper}`] || DEFAULT_MODELS[cls];
  if (!MODEL_ID.test(model)) throw new AiConfigError(`DT_AI_MODEL_${upper} is not a model id`);
  const e = env[`DT_AI_EFFORT_${upper}`] || effort;
  if (!EFFORTS.includes(e as Effort)) throw new AiConfigError(`DT_AI_EFFORT_${upper} must be low, medium or high`);
  const fb = env[`DT_AI_SERVER_FALLBACK_${upper}`];
  if (fb !== undefined && fb !== "" && fb !== "on" && fb !== "off") throw new AiConfigError(`DT_AI_SERVER_FALLBACK_${upper} must be on or off`);
  return { model, effort: e as Effort, serverFallback: fb ? fb === "on" : serverFallback };
}

function openaiModel(env: NodeJS.ProcessEnv, cls: ModelClass): string {
  const name = `DT_AI_OPENAI_MODEL_${cls.toUpperCase()}`;
  const model = env[name] || DEFAULT_OPENAI_MODELS[cls];
  if (!OPENAI_MODEL_ID.test(model)) throw new AiConfigError(`${name} is not a model id`);
  return model;
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  return {
    classes: {
      // Summaries and classification: cheap and quick. Haiku has no server-side fallback.
      fast: choice(env, "fast", "low", false),
      // Drafting and the assistant.
      smart: choice(env, "smart", "medium", true),
    },
    openaiModels: { fast: openaiModel(env, "fast"), smart: openaiModel(env, "smart") },
    managedMonthlyTokens: int(env, "DT_AI_MANAGED_MONTHLY_TOKENS", 2_000_000, 1, 1_000_000_000),
    maxInputChars: int(env, "DT_AI_MAX_INPUT_CHARS", 400_000, 1_000, 4_000_000),
    maxOutputTokens: int(env, "DT_AI_MAX_OUTPUT_TOKENS", 8_192, 64, 64_000),
    callsPerMinute: int(env, "DT_AI_CALLS_PER_MINUTE", 20, 1, 10_000),
    keyChecksPerHour: int(env, "DT_AI_KEY_CHECKS_PER_HOUR", 10, 1, 10_000),
    timeoutMs: int(env, "DT_AI_TIMEOUT_MS", 120_000, 1_000, 900_000),
    assistantMaxSteps: int(env, "DT_AI_ASSISTANT_MAX_STEPS", 6, 2, 20),
    assistantMaxTurnTokens: int(env, "DT_AI_ASSISTANT_MAX_TURN_TOKENS", 200_000, 1_000, 2_000_000),
  };
}
