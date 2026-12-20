import { readSse } from "./anthropic.provider.js";
import { AiProviderError, type AiProvider, type ProviderBlock, type ProviderErrorCode, type ProviderEvent, type ProviderMessage, type ProviderRequest, type StopReason } from "./provider.js";

// OpenAI-compatible Chat Completions over plain `fetch` (TASK-073, ADR-087: no SDK dependency). Works with the OpenAI API
// and with endpoints that speak the same protocol (OpenRouter, Mistral, a self-hosted server on a public name). Streaming
// with server-sent `data:` chunks ending in `[DONE]`; usage from the last chunk (`stream_options.include_usage`). The key
// check lists models (no tokens). Error bodies are dropped except a bounded `code` of a 400 answer: only a stable code
// survives (the provider's message could echo input).

export const OPENAI_API = "https://api.openai.com/v1";

const BY_STATUS: Record<number, ProviderErrorCode> = { 401: "invalid_key", 403: "permission", 404: "bad_request", 408: "timeout", 413: "too_large", 422: "bad_request", 429: "rate_limited", 503: "overloaded", 529: "overloaded" };
const STOP: Record<string, StopReason> = { stop: "end", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use", content_filter: "refusal" };
/** Error codes in a 400 body or a stream error that mean "the input is too long". */
const TOO_LARGE = new Set(["context_length_exceeded", "string_above_max_length"]);

function statusCode(status: number): ProviderErrorCode {
  return BY_STATUS[status] ?? (status >= 500 ? "unavailable" : "bad_request");
}

/** Abort by the gateway's timeout → `timeout`; any other failure of the transport → `network`; a caller's abort stays. */
function transportError(err: unknown, signal: AbortSignal): unknown {
  if (err instanceof AiProviderError) return err;
  if (signal.aborted) return (signal.reason as Error | undefined)?.name === "TimeoutError" ? new AiProviderError("timeout") : err;
  return new AiProviderError("network");
}

/** The `error.code` of a 400 body, read up to 4 KB; nothing else of the body is kept. */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const text = await res.text();
    if (text.length > 4096) return undefined;
    const code = (JSON.parse(text) as { error?: { code?: unknown } }).error?.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

const textOf = (blocks: readonly ProviderBlock[]) =>
  blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text)
    .join("\n\n");

/**
 * The gateway's conversation (Anthropic-shaped blocks, ADR-062) as Chat Completions messages: an assistant turn's text and
 * `tool_use` blocks become one message with `tool_calls`; `tool_result` blocks become `tool` messages (an error result is
 * marked in its text, the protocol has no flag); other blocks (e.g. thinking of another provider) are dropped.
 */
export function toChatMessages(system: string, messages: readonly ProviderMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "assistant") {
      const calls = m.content.filter((b): b is Extract<ProviderBlock, { type: "tool_use" }> => b.type === "tool_use" && typeof (b as { id?: unknown }).id === "string");
      const text = textOf(m.content);
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) } : {}),
      });
      continue;
    }
    for (const b of m.content) {
      if (b.type !== "tool_result") continue;
      const r = b as Extract<ProviderBlock, { type: "tool_result" }>;
      out.push({ role: "tool", tool_call_id: r.tool_use_id, content: r.is_error ? `[error] ${r.content}` : r.content });
    }
    const text = textOf(m.content);
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

interface Chunk {
  choices?: { index?: number; delta?: { content?: string | null; refusal?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { code?: unknown; type?: unknown };
}

export interface OpenAiProviderOptions {
  /** The API prefix, e.g. `https://api.openai.com/v1` (checked by the caller: `checkBaseUrl`). */
  baseUrl?: string;
  /** The transport; in production the SSRF-guarded fetch (`guardedFetch`), in tests a local stand-in. */
  fetch?: typeof fetch;
}

export class OpenAiProvider implements AiProvider {
  readonly name = "openai";
  constructor(private readonly options: OpenAiProviderOptions = {}) {}

  private get base(): string {
    return (this.options.baseUrl ?? OPENAI_API).replace(/\/+$/, "");
  }

  /** The OpenAI API itself takes `max_completion_tokens` (its reasoning models refuse `max_tokens`); others know `max_tokens`. */
  private get officialApi(): boolean {
    try {
      return new URL(this.base).hostname === "api.openai.com";
    } catch {
      return false;
    }
  }

  private headers(apiKey: string): Record<string, string> {
    return { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
  }

  private async send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await (this.options.fetch ?? fetch)(url, { ...init, signal, redirect: "manual" });
    } catch (err) {
      throw transportError(err, signal);
    }
    if (!res.ok) {
      if (res.status === 400) {
        const code = await errorCode(res);
        throw new AiProviderError(code && TOO_LARGE.has(code) ? "too_large" : "bad_request", 400);
      }
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError(statusCode(res.status), res.status);
    }
    return res;
  }

  async checkKey(apiKey: string, signal: AbortSignal): Promise<void> {
    const res = await this.send(`${this.base}/models`, { method: "GET", headers: this.headers(apiKey) }, signal);
    await res.body?.cancel().catch(() => undefined);
  }

  async *stream(req: ProviderRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const tools = req.tools?.length ? req.tools : undefined;
    const messages = req.messages ? toChatMessages(req.system, req.messages) : [{ role: "system", content: req.system }, { role: "user", content: req.content.map((c) => c.text).join("\n\n") }];
    // `effort` and the server-side fallback are Anthropic features: not sent (not every compatible model accepts
    // `reasoning_effort`), the model's own default applies (ADR-087).
    const body = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(this.officialApi ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens }),
      ...(tools
        ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })), tool_choice: req.toolChoice ?? "auto" }
        : {}),
    };
    const res = await this.send(`${this.base}/chat/completions`, { method: "POST", headers: this.headers(req.apiKey), body: JSON.stringify(body) }, signal);
    if (!res.body) throw new AiProviderError("unavailable", res.status);

    let text = "";
    const calls: { id: string; name: string; args: string }[] = [];
    let finish: string | null = null;
    let refused = false;
    try {
      for await (const { data } of readSse(res.body)) {
        if (data.trim() === "[DONE]") break;
        let chunk: Chunk;
        try {
          chunk = JSON.parse(data) as Chunk;
        } catch {
          throw new AiProviderError("unavailable");
        }
        if (chunk.error) {
          const code = typeof chunk.error.code === "string" ? chunk.error.code : "";
          throw new AiProviderError(TOO_LARGE.has(code) ? "too_large" : code === "rate_limit_exceeded" ? "rate_limited" : "unavailable");
        }
        if (chunk.usage) {
          const u: { inputTokens?: number; outputTokens?: number } = {};
          if (typeof chunk.usage.prompt_tokens === "number") u.inputTokens = chunk.usage.prompt_tokens;
          if (typeof chunk.usage.completion_tokens === "number") u.outputTokens = chunk.usage.completion_tokens;
          yield { type: "usage", usage: u };
        }
        // One completion is asked for (no `n`): only choice 0 counts.
        const choice = chunk.choices?.find((c) => (c.index ?? 0) === 0);
        if (!choice) continue;
        const d = choice.delta;
        const piece = d?.content ?? d?.refusal;
        if (piece) {
          text += piece;
          yield { type: "text", text: piece };
        }
        if (d?.refusal) refused = true;
        for (const tc of d?.tool_calls ?? []) {
          const i = tc.index ?? calls.length;
          const call = (calls[i] ??= { id: "", name: "", args: "" });
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.name += tc.function.name;
          if (tc.function?.arguments) call.args += tc.function.arguments;
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (err) {
      throw transportError(err, signal);
    }
    // A stream cut before a finish reason is a failure, not a short answer. Some servers close without `[DONE]` once
    // they gave the finish reason (and usage): that counts as complete.
    if (!finish) throw new AiProviderError("network");

    const toolUses = calls
      .filter((c) => c && c.name)
      .map((c, n) => {
        let input: unknown;
        try {
          input = c.args ? (JSON.parse(c.args) as unknown) : {};
        } catch {
          input = null; // the tool loop answers it as an invalid call
        }
        return { id: c.id || `call_${n}`, name: c.name, input };
      });
    for (const t of toolUses) yield { type: "tool_use", ...t };
    const content: ProviderBlock[] = [...(text ? [{ type: "text" as const, text }] : []), ...toolUses.map((t) => ({ type: "tool_use" as const, ...t }))];
    yield { type: "turn", content };
    // Some compatible servers end a tool call with "stop": the calls decide.
    yield { type: "stop", reason: toolUses.length ? "tool_use" : refused ? "refusal" : (STOP[finish] ?? "other") };
  }
}
