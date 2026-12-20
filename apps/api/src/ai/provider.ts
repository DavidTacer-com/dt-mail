import type { Effort } from "./ai.config.js";

// Provider adapter interface of the AI gateway (TASK-026, ADR-014/059). Features never see it: they call the gateway.

export interface ProviderRequest {
  /** The key to call with (the user's BYOK key or the platform key). Never logged. */
  apiKey: string;
  model: string;
  /** Fixed instructions of the gateway and the feature. Never mail content (`buildPrompt` keeps it out). */
  system: string;
  /** One user turn: delimited data blocks, then the feature's prompt. Ignored when `messages` is set. */
  content: { type: "text"; text: string }[];
  /** A whole conversation (the assistant's tool loop, TASK-029); replaces `content`. */
  messages?: ProviderMessage[];
  /** Tools the model may call (TASK-029); `toolChoice: "none"` forbids calling them on this step. */
  tools?: ProviderTool[];
  toolChoice?: "auto" | "none";
  maxTokens: number;
  effort: Effort;
  serverFallback: boolean;
}

/** A content block of a conversation turn. Assistant blocks are replayed as the provider sent them (opaque fields kept). */
export type ProviderBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  | ({ type: string } & Record<string, unknown>);

export interface ProviderMessage {
  role: "user" | "assistant";
  content: ProviderBlock[];
}

export interface ProviderTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
}

export type StopReason = "end" | "max_tokens" | "refusal" | "tool_use" | "other";

export type ProviderEvent =
  | { type: "text"; text: string }
  /** Cumulative counts so far; the last one wins. */
  | { type: "usage"; usage: Partial<ProviderUsage> }
  | { type: "stop"; reason: StopReason }
  /** A finished tool call the model asks for (its input parsed). */
  | { type: "tool_use"; id: string; name: string; input: unknown }
  /** The whole assistant turn, as it must be sent back in the next request of a tool loop (last event before `stop`). */
  | { type: "turn"; content: ProviderBlock[] };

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
  | "network"
  /** The endpoint's host is not on the public internet now (SSRF guard of an OpenAI-compatible base URL, TASK-073). */
  | "blocked";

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
