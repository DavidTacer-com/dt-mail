import type { Effort } from "./ai.config.js";

// Provider adapter interface of the AI gateway (TASK-026, ADR-014/059). Features never see it: they call the gateway.

export interface ProviderRequest {
  /** The key to call with (the user's BYOK key or the platform key). Never logged. */
  apiKey: string;
  model: string;
  /** Fixed instructions of the gateway and the feature. Never mail content (`buildPrompt` keeps it out). */
  system: string;
  /** One user turn: delimited data blocks, then the feature's prompt. */
  content: { type: "text"; text: string }[];
  maxTokens: number;
  effort: Effort;
  serverFallback: boolean;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
}

export type StopReason = "end" | "max_tokens" | "refusal" | "other";

export type ProviderEvent =
  | { type: "text"; text: string }
  /** Cumulative counts so far; the last one wins. */
  | { type: "usage"; usage: Partial<ProviderUsage> }
  | { type: "stop"; reason: StopReason };

/** Stable codes of provider failures; nothing of the provider's own message is kept (it could echo input). */
export type ProviderErrorCode =
  | "invalid_key"
  | "permission"
  | "rate_limited"
  | "overloaded"
  | "too_large"
  | "bad_request"
  | "unavailable"
  | "timeout"
  | "network";

export class AiProviderError extends Error {
  override name = "AiProviderError";
  constructor(
    readonly code: ProviderErrorCode,
    readonly status?: number,
  ) {
    super(`AI provider error: ${code}${status ? ` (${status})` : ""}`);
  }
}

export interface AiProvider {
  readonly name: string;
  /** Streams one completion. Throws `AiProviderError` (before or during the stream). */
  stream(req: ProviderRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
  /** Checks a key with a call that costs no tokens. Throws `AiProviderError` (`invalid_key` for a wrong key). */
  checkKey(apiKey: string, signal: AbortSignal): Promise<void>;
}

/** Injection token of the provider (tests replace it with the fake). */
export const AI_PROVIDER = Symbol("AI_PROVIDER");
