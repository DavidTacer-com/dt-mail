import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANTHROPIC_VERSION, AnthropicProvider, replayTurn } from "./anthropic.provider.js";
import { AiProviderError, type ProviderEvent, type ProviderRequest } from "./provider.js";

// The adapter against a local stand-in of the Messages API (no network, no paid model): request shape, stream parsing,
// error mapping. Event shapes follow the documented streaming format.

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
let handler: Handler;
let server: Server;
let provider: AnthropicProvider;
const seen: { headers: IncomingMessage["headers"]; body: string; url: string }[] = [];

const sse = (events: [string, unknown][]) => events.map(([e, d]) => `event: ${e}\r\ndata: ${JSON.stringify(d)}\r\n\r\n`).join("");

const REQ: ProviderRequest = { apiKey: "sk-ant-test-0000", model: "claude-haiku-5-5", system: "rules", content: [{ type: "text", text: "<mail_data>x</mail_data>" }, { type: "text", text: "go" }], maxTokens: 300, effort: "low", serverFallback: false };

const STREAM: [string, unknown][] = [
  ["message_start", { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 40, cache_read_input_tokens: 2, output_tokens: 1 } } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hidden" } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["ping", { type: "ping" }],
  ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Zdravo, " } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "svet ✓" } }],
  ["content_block_stop", { type: "content_block_stop", index: 1 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } }],
  ["message_stop", { type: "message_stop" }],
];

async function collect(it: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> {
  const out: ProviderEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

async function failure(fn: () => Promise<unknown>): Promise<AiProviderError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AiProviderError) return err;
    throw err;
  }
  throw new Error("expected an AiProviderError");
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push({ headers: req.headers, body, url: req.url ?? "" });
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  provider = new AnthropicProvider({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("AnthropicProvider.stream", () => {
  it("sends the documented request and yields text of text blocks only, usage and the stop reason", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Split mid-event to exercise the parser's buffering.
      const s = sse(STREAM);
      res.write(s.slice(0, 333));
      res.end(s.slice(333));
    };
    seen.length = 0;
    const events = await collect(provider.stream(REQ, new AbortController().signal));
    expect(events).toEqual([
      { type: "usage", usage: { inputTokens: 42, outputTokens: 1 } },
      { type: "text", text: "Zdravo, " },
      { type: "text", text: "svet ✓" },
      { type: "usage", usage: { outputTokens: 12 } },
      { type: "turn", content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: "Zdravo, svet ✓" }] },
      { type: "stop", reason: "end" },
    ]);
    const call = seen[0]!;
    expect(call.url).toBe("/v1/messages");
    expect(call.headers["x-api-key"]).toBe("sk-ant-test-0000");
    expect(call.headers["anthropic-version"]).toBe(ANTHROPIC_VERSION);
    expect(call.headers["anthropic-beta"]).toBeUndefined();
    expect(JSON.parse(call.body)).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 300,
      stream: true,
      system: "rules",
      messages: [{ role: "user", content: REQ.content }],
      output_config: { effort: "low" },
    });
  });

  it("tool use: sends the conversation and tools, parses tool calls, rebuilds the turn with the thinking signature", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        sse([
          STREAM[0]!,
          ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
          ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } }],
          ["content_block_stop", { type: "content_block_stop", index: 0 }],
          ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "search_mail", input: {} } }],
          ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"query": "ACF' } }],
          ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: ' migracija"}' } }],
          ["content_block_stop", { type: "content_block_stop", index: 1 }],
          ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_2", name: "list_mailboxes", input: {} } }],
          ["content_block_stop", { type: "content_block_stop", index: 2 }],
          ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } }],
        ]),
      );
    };
    seen.length = 0;
    const messages = [
      { role: "user" as const, content: [{ type: "text", text: "Kaj je pisal Oliver?" }] },
      { role: "assistant" as const, content: [{ type: "tool_use", id: "toolu_0", name: "list_folders", input: {} }] },
      { role: "user" as const, content: [{ type: "tool_result", tool_use_id: "toolu_0", content: "none" }] },
    ];
    const tools = [{ name: "search_mail", description: "d", inputSchema: { type: "object" } }];
    const events = await collect(provider.stream({ ...REQ, messages, tools, toolChoice: "none" }, new AbortController().signal));
    expect(events.filter((e) => e.type === "tool_use" || e.type === "turn" || e.type === "stop")).toEqual([
      { type: "tool_use", id: "toolu_1", name: "search_mail", input: { query: "ACF migracija" } },
      { type: "tool_use", id: "toolu_2", name: "list_mailboxes", input: {} },
      {
        type: "turn",
        content: [
          { type: "thinking", thinking: "", signature: "sig-1" },
          { type: "tool_use", id: "toolu_1", name: "search_mail", input: { query: "ACF migracija" } },
          { type: "tool_use", id: "toolu_2", name: "list_mailboxes", input: {} },
        ],
      },
      { type: "stop", reason: "tool_use" },
    ]);
    const body = JSON.parse(seen[0]!.body) as Record<string, unknown>;
    expect(body.messages).toEqual(messages);
    expect(body.tools).toEqual([{ name: "search_mail", description: "d", input_schema: { type: "object" } }]);
    expect(body.tool_choice).toEqual({ type: "none" });
  });

  it("replayTurn: after a mid-output fallback only text stays before the boundary; earlier tool calls are not run", () => {
    const blocks = [
      { type: "thinking", thinking: "", signature: "a" },
      { type: "text", text: "Del" },
      { type: "tool_use", id: "t0", name: "search_mail", input: {} },
      { type: "fallback", from: { model: "x" }, to: { model: "y" } },
      { type: "thinking", thinking: "", signature: "b" },
      { type: "tool_use", id: "t1", name: "get_thread", input: { threadId: "1" } },
    ];
    expect(replayTurn(blocks)).toEqual({ content: [blocks[1], blocks[3], blocks[4], blocks[5]], toolUses: [{ id: "t1", name: "get_thread", input: { threadId: "1" } }] });
    expect(replayTurn(blocks.slice(0, 3)).content).toEqual(blocks.slice(0, 3));
  });

  it("asks for the server-side refusal fallback when the class has it, and reports a refusal", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse([STREAM[0]!, ["message_delta", { type: "message_delta", delta: { stop_reason: "refusal" }, usage: { output_tokens: 0 } }]]));
    };
    seen.length = 0;
    const events = await collect(provider.stream({ ...REQ, serverFallback: true }, new AbortController().signal));
    expect(events.at(-1)).toEqual({ type: "stop", reason: "refusal" });
    expect(seen[0]!.headers["anthropic-beta"]).toBe("server-side-fallback-2026-07-01");
    expect(JSON.parse(seen[0]!.body).fallbacks).toBe("default");
  });

  it.each([
    [401, "invalid_key"],
    [403, "permission"],
    [413, "too_large"],
    [429, "rate_limited"],
    [400, "bad_request"],
    [500, "unavailable"],
    [529, "overloaded"],
  ] as const)("maps HTTP %i to %s (the error body is dropped)", async (status, code) => {
    handler = (_req, _body, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "x", message: "echo of input" } }));
    };
    const err = await failure(() => collect(provider.stream(REQ, new AbortController().signal)));
    expect(err.code).toBe(code);
    expect(err.message).not.toContain("echo");
  });

  it("maps an error event in the stream and a stream cut before the stop", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse([STREAM[0]!, ["error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]]));
    };
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("overloaded");
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse(STREAM.slice(0, 7)));
    };
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("network");
  });

  it("a timeout of the gateway's signal is `timeout`", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sse(STREAM.slice(0, 2))); // never finishes
    };
    expect((await failure(() => collect(provider.stream(REQ, AbortSignal.timeout(150))))).code).toBe("timeout");
  });
});

describe("AnthropicProvider.checkKey", () => {
  it("lists models with the key (no tokens); 401 → invalid_key", async () => {
    handler = (req, _body, res) => {
      res.writeHead(req.headers["x-api-key"] === "sk-ant-good" ? 200 : 401, { "content-type": "application/json" });
      res.end("{}");
    };
    seen.length = 0;
    await provider.checkKey("sk-ant-good", new AbortController().signal);
    expect(seen[0]!.url).toBe("/v1/models?limit=1");
    expect(seen[0]!.body).toBe("");
    expect((await failure(() => provider.checkKey("sk-ant-bad", new AbortController().signal))).code).toBe("invalid_key");
  });

  it("an unreachable host is `network`", async () => {
    const down = new AnthropicProvider({ baseUrl: "http://127.0.0.1:1" });
    expect((await failure(() => down.checkKey("k", new AbortController().signal))).code).toBe("network");
  });
});
