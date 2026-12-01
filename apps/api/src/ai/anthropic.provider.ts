import { AiProviderError, type AiProvider, type ProviderBlock, type ProviderErrorCode, type ProviderEvent, type ProviderRequest, type StopReason } from "./provider.js";

// Anthropic Messages API over plain `fetch` (TASK-026, ADR-059: no SDK dependency). Streaming with server-sent events;
// the key check lists models, which costs no tokens. Error bodies are read and dropped: only a stable code survives.

export const ANTHROPIC_API = "https://api.anthropic.com";
export const ANTHROPIC_VERSION = "2026-10-21";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const BY_STATUS: Record<number, ProviderErrorCode> = { 401: "invalid_key", 403: "permission", 413: "too_large", 429: "rate_limited", 529: "overloaded" };
const BY_TYPE: Record<string, ProviderErrorCode> = {
  authentication_error: "invalid_key",
  permission_error: "permission",
  rate_limit_error: "rate_limited",
  overloaded_error: "overloaded",
  request_too_large: "too_large",
  invalid_request_error: "bad_request",
  not_found_error: "bad_request",
  api_error: "unavailable",
};
const STOP: Record<string, StopReason> = { end_turn: "end", stop_sequence: "end", max_tokens: "max_tokens", refusal: "refusal", tool_use: "tool_use" };

function statusCode(status: number): ProviderErrorCode {
  return BY_STATUS[status] ?? (status >= 500 ? "unavailable" : "bad_request");
}

/** Abort by the gateway's timeout → `timeout`; any other failure of the transport → `network`; a caller's abort stays. */
function transportError(err: unknown, signal: AbortSignal): unknown {
  if (err instanceof AiProviderError) return err;
  if (signal.aborted) return (signal.reason as Error | undefined)?.name === "TimeoutError" ? new AiProviderError("timeout") : err;
  return new AiProviderError("network");
}

interface SseMessage {
  event: string;
  data: string;
}

/** Splits a byte stream into server-sent events (`event:` and `data:` lines; comments ignored). */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n?/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) yield { event, data: data.join("\n") };
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function usageOf(u: Usage | undefined): { inputTokens?: number; outputTokens?: number } {
  if (!u) return {};
  const out: { inputTokens?: number; outputTokens?: number } = {};
  if (typeof u.input_tokens === "number") out.inputTokens = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  if (typeof u.output_tokens === "number") out.outputTokens = u.output_tokens;
  return out;
}

export class AnthropicProvider implements AiProvider {
  readonly name = "anthropic";
  constructor(private readonly options: { baseUrl?: string; fetch?: typeof fetch } = {}) {}

  private get base(): string {
    return this.options.baseUrl ?? ANTHROPIC_API;
  }

  private headers(apiKey: string, beta?: string): Record<string, string> {
    return { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json", ...(beta ? { "anthropic-beta": beta } : {}) };
  }

  private async send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await (this.options.fetch ?? fetch)(url, { ...init, signal });
    } catch (err) {
      throw transportError(err, signal);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError(statusCode(res.status), res.status);
    }
    return res;
  }

  async checkKey(apiKey: string, signal: AbortSignal): Promise<void> {
    const res = await this.send(`${this.base}/v1/models?limit=1`, { method: "GET", headers: this.headers(apiKey) }, signal);
    await res.body?.cancel().catch(() => undefined);
  }

  async *stream(req: ProviderRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const tools = req.tools?.length ? req.tools : undefined;
    const body = {
      model: req.model,
      max_tokens: req.maxTokens,
      stream: true,
      system: req.system,
      messages: req.messages ?? [{ role: "user", content: req.content }],
      output_config: { effort: req.effort },
      ...(tools ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })), tool_choice: { type: req.toolChoice ?? "auto" } } : {}),
      ...(req.serverFallback ? { fallbacks: "default" } : {}),
    };
    const res = await this.send(`${this.base}/v1/messages`, { method: "POST", headers: this.headers(req.apiKey, req.serverFallback ? FALLBACK_BETA : undefined), body: JSON.stringify(body) }, signal);
    if (!res.body) throw new AiProviderError("unavailable", res.status);
    // Every block is rebuilt (thinking with its signature too), so a tool loop can send the turn back unchanged.
    // Text deltas are yielded for text blocks only.
    const blocks: Record<string, unknown>[] = [];
    const json = new Map<number, string>();
    let stopped = false;
    try {
      for await (const { event, data } of readSse(res.body)) {
        if (event === "ping") continue;
        let msg: {
          type?: string;
          index?: number;
          message?: { usage?: Usage };
          content_block?: Record<string, unknown>;
          delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string };
          usage?: Usage;
          error?: { type?: string };
        };
        try {
          msg = JSON.parse(data) as typeof msg;
        } catch {
          throw new AiProviderError("unavailable");
        }
        const i = msg.index;
        const block = typeof i === "number" ? blocks[i] : undefined;
        switch (msg.type ?? event) {
          case "message_start":
            yield { type: "usage", usage: usageOf(msg.message?.usage) };
            break;
          case "content_block_start":
            if (typeof i === "number" && msg.content_block && typeof msg.content_block.type === "string") {
              blocks[i] = { ...msg.content_block };
              if (msg.content_block.type === "tool_use") json.set(i, "");
            }
            break;
          case "content_block_delta": {
            const d = msg.delta;
            if (!block || !d) break;
            if (d.type === "text_delta" && block.type === "text" && d.text) {
              block.text = `${(block.text as string | undefined) ?? ""}${d.text}`;
              yield { type: "text", text: d.text };
            } else if (d.type === "thinking_delta" && d.thinking) block.thinking = `${(block.thinking as string | undefined) ?? ""}${d.thinking}`;
            else if (d.type === "signature_delta" && d.signature) block.signature = d.signature;
            else if (d.type === "input_json_delta" && typeof i === "number" && d.partial_json) json.set(i, (json.get(i) ?? "") + d.partial_json);
            break;
          }
          case "content_block_stop":
            if (block?.type === "tool_use" && typeof i === "number") {
              const raw = json.get(i) ?? "";
              try {
                block.input = raw ? (JSON.parse(raw) as unknown) : {};
              } catch {
                block.input = null; // the tool loop answers it as an invalid call
              }
            }
            break;
          case "message_delta":
            yield { type: "usage", usage: usageOf(msg.usage) };
            if (msg.delta?.stop_reason) {
              stopped = true;
              const { content, toolUses } = replayTurn(blocks.filter(Boolean) as ProviderBlock[]);
              for (const t of toolUses) yield { type: "tool_use", id: t.id, name: t.name, input: t.input };
              yield { type: "turn", content };
              yield { type: "stop", reason: STOP[msg.delta.stop_reason] ?? "other" };
            }
            break;
          case "error":
            throw new AiProviderError(BY_TYPE[msg.error?.type ?? ""] ?? "unavailable");
          default:
            break;
        }
      }
    } catch (err) {
      throw transportError(err, signal);
    }
    // A stream cut before message_delta is a failure, not a short answer.
    if (!stopped) throw new AiProviderError("network");
  }
}

/**
 * The assistant turn as it is sent back, and the tool calls to run. After a mid-output server-side fallback the blocks
 * before the last `fallback` block keep only text (thinking and tool calls of the model that declined are not sent back
 * and not run); the `fallback` block stays where it was.
 */
export function replayTurn(blocks: readonly ProviderBlock[]): { content: ProviderBlock[]; toolUses: { id: string; name: string; input: unknown }[] } {
  const boundary = blocks.map((b) => b.type).lastIndexOf("fallback");
  const content = blocks.filter((b, i) => i >= boundary || b.type === "text");
  const toolUses = content.filter((b): b is Extract<ProviderBlock, { type: "tool_use" }> => b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string");
  return { content, toolUses: toolUses.map((t) => ({ id: t.id, name: t.name, input: t.input })) };
}
