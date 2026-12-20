import { checkBaseUrl, type OpenAiEndpoints } from "./openai-endpoint.js";
import { OPENAI_API } from "./openai.provider.js";
import { AiProviderError, type AiProvider, type ProviderBlock, type ProviderErrorCode, type ProviderEvent, type ProviderRequest } from "./provider.js";

// Fake provider for tests (TASK-026): no network, no paid model (ADR-014). Deterministic reply in chunks, token counts
// of ~4 characters per token, scripted failures; keeps the requests it got so tests can check what a provider would see.

export const FAKE_VALID_KEY_PREFIX = "sk-ant-fake-valid-";

/** One scripted model turn (TASK-029): text, then tool calls (ids are made up). */
export interface FakeTurn {
  text?: string;
  tools?: { name: string; input: unknown }[];
  /** Output tokens reported for the turn (default ~4 characters per token). */
  outputTokens?: number;
}

export interface FakeOptions {
  /** Tool loops: the turn for this request (`step` counts requests since the options were set, from 0). */
  script?: (req: ProviderRequest, step: number) => FakeTurn;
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
  /** `name` is what `ai_usage.provider` records (e.g. "openai" when it stands in for an OpenAI-compatible endpoint). */
  constructor(readonly name = "fake") {}
  readonly requests: ProviderRequest[] = [];
  readonly keyChecks: string[] = [];
  private opts: FakeOptions = {};
  private step = 0;

  get options(): FakeOptions {
    return this.opts;
  }

  set options(o: FakeOptions) {
    this.opts = o;
    this.step = 0;
  }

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
    const input = req.system.length + JSON.stringify(req.messages ?? req.content).length;
    yield { type: "usage", usage: { inputTokens: tokens(input), outputTokens: 1 } };
    if (o.script) {
      const scripted = o.script(req, this.step++);
      // Like the real API: no tool calls on a step with tool_choice "none" or without tools.
      const turn = req.toolChoice === "none" || !req.tools?.length ? { ...scripted, tools: [] } : scripted;
      const content: ProviderBlock[] = [{ type: "thinking", thinking: "", signature: `fake-signature-${this.step}` }];
      if (turn.text) {
        content.push({ type: "text", text: turn.text });
        yield { type: "text", text: turn.text };
      }
      for (const [n, t] of (turn.tools ?? []).entries()) {
        const id = `toolu_fake_${this.step}_${n}`;
        content.push({ type: "tool_use", id, name: t.name, input: t.input });
        yield { type: "tool_use", id, name: t.name, input: t.input };
      }
      yield { type: "usage", usage: { outputTokens: turn.outputTokens ?? tokens((turn.text ?? "").length + JSON.stringify(turn.tools ?? []).length) } };
      yield { type: "turn", content };
      yield { type: "stop", reason: turn.tools?.length ? "tool_use" : "end" };
      return;
    }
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

/** Synthetic DNS for base URL checks in tests: `*.internal.test` is private, `nxdomain.test` does not resolve, the rest public. */
export const fakeEndpointPolicy = {
  async resolve(host: string) {
    await Promise.resolve();
    if (host === "nxdomain.test" || host.endsWith(".nxdomain.test")) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    if (host.endsWith(".internal.test")) return [{ address: "10.0.0.7", family: 4 as const }];
    if (host.endsWith(".mixed.test")) return [{ address: "93.184.216.34", family: 4 as const }, { address: "127.0.0.1", family: 4 as const }];
    return [{ address: "93.184.216.34", family: 4 as const }];
  },
  isAllowedAddress: (ip: string) => ip === "93.184.216.34",
  ports: new Set([443, 8443]),
};

/** OpenAI-compatible endpoints for tests (TASK-073): every base URL is served by `fake`; the base URLs it was asked for are kept. */
export function fakeOpenAiEndpoints(fake: FakeProvider = new FakeProvider("openai")): OpenAiEndpoints & { baseUrls: string[]; fake: FakeProvider } {
  const baseUrls: string[] = [];
  return {
    fake,
    baseUrls,
    defaultBaseUrl: OPENAI_API,
    provider(baseUrl) {
      baseUrls.push(baseUrl);
      return fake;
    },
    checkBaseUrl: (raw) => checkBaseUrl(raw, fakeEndpointPolicy),
  };
}
