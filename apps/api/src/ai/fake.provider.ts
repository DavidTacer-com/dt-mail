import { AiProviderError, type AiProvider, type ProviderErrorCode, type ProviderEvent, type ProviderRequest } from "./provider.js";

// Fake provider for tests (TASK-026): no network, no paid model (ADR-014). Deterministic reply in chunks, token counts
// of ~4 characters per token, scripted failures; keeps the requests it got so tests can check what a provider would see.

export const FAKE_VALID_KEY_PREFIX = "sk-ant-fake-valid-";

export interface FakeOptions {
  /** The reply; default echoes the number of data blocks and the prompt length. */
  reply?: (req: ProviderRequest) => string;
  chunkSize?: number;
  /** Fail before any event. */
  failWith?: ProviderErrorCode;
  /** Fail after this many text chunks. */
  failAfterChunks?: number;
  stopReason?: "end" | "max_tokens" | "refusal";
  /** Wait between chunks (to test aborts). */
  delayMs?: number;
}

const tokens = (chars: number) => Math.ceil(chars / 4);

export class FakeProvider implements AiProvider {
  readonly name = "fake";
  readonly requests: ProviderRequest[] = [];
  readonly keyChecks: string[] = [];
  options: FakeOptions = {};

  async checkKey(apiKey: string): Promise<void> {
    this.keyChecks.push(apiKey);
    await Promise.resolve();
    if (this.options.failWith) throw new AiProviderError(this.options.failWith);
    if (!apiKey.startsWith(FAKE_VALID_KEY_PREFIX)) throw new AiProviderError("invalid_key", 401);
  }

  async *stream(req: ProviderRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    this.requests.push(req);
    const o = this.options;
    if (o.failWith && o.failAfterChunks === undefined) throw new AiProviderError(o.failWith);
    if (!req.apiKey.startsWith(FAKE_VALID_KEY_PREFIX)) throw new AiProviderError("invalid_key", 401);
    const input = req.system.length + req.content.reduce((n, c) => n + c.text.length, 0);
    yield { type: "usage", usage: { inputTokens: tokens(input), outputTokens: 1 } };
    const reply = o.reply?.(req) ?? `fake reply: ${req.content.length - 1} data block(s), prompt ${req.content.at(-1)?.text.length ?? 0} chars`;
    const size = o.chunkSize ?? 8;
    let sent = 0;
    for (let i = 0; i < reply.length; i += size) {
      if (o.failWith && o.failAfterChunks !== undefined && sent >= o.failAfterChunks) throw new AiProviderError(o.failWith);
      if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
      if (signal.aborted) throw signal.reason;
      yield { type: "text", text: reply.slice(i, i + size) };
      sent += 1;
    }
    yield { type: "usage", usage: { outputTokens: tokens(reply.length) } };
    yield { type: "stop", reason: o.stopReason ?? "end" };
  }
}
