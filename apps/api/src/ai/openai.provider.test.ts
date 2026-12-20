import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeEndpointPolicy } from "./fake.provider.js";
import { checkBaseUrl, guardedFetch, normalizeBaseUrl } from "./openai-endpoint.js";
import { OpenAiProvider, toChatMessages } from "./openai.provider.js";
import { AiProviderError, type ProviderEvent, type ProviderRequest } from "./provider.js";

// The OpenAI-compatible adapter (TASK-073) against a local stand-in of the Chat Completions API (no network, no paid
// model): request shape, `data:` stream parsing with `[DONE]`, usage from the last chunk, tool calls, error mapping and
// the key check. Calls go through the SSRF-guarded transport with a policy that allows only the loopback stand-in.

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
let handler: Handler;
let server: Server;
let port: number;
let provider: OpenAiProvider;
const seen: { method: string; headers: IncomingMessage["headers"]; body: string; url: string }[] = [];

const KEY = "sk-test-openai-0000000000";
const REQ: ProviderRequest = { apiKey: KEY, model: "gpt-test-fast", system: "rules", content: [{ type: "text", text: "<mail_data>x</mail_data>" }, { type: "text", text: "go" }], maxTokens: 300, effort: "low", serverFallback: true };

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
const sse = (chunks: unknown[], done = true) => `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}${done ? "data: [DONE]\n\n" : ""}`;
const TEXT = [chunk({ role: "assistant", content: "" }), chunk({ content: "Zdravo, " }), chunk({ content: "svet ✓" }), chunk({}, "stop"), { id: "c1", choices: [], usage: { prompt_tokens: 42, completion_tokens: 7, total_tokens: 49 } }];

function stream(body: string, split = 0): Handler {
  return (_req, _body, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (split) res.write(body.slice(0, split));
    res.end(split ? body.slice(split) : body);
  };
}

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

const loopback = { resolve: async () => [{ address: "127.0.0.1", family: 4 as const }], isAllowedAddress: (ip: string) => ip === "127.0.0.1", ports: new Set<number>() };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", headers: req.headers, body, url: req.url ?? "" });
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  loopback.ports.add(port);
  provider = new OpenAiProvider({ baseUrl: `http://localhost:${port}/v1/`, fetch: guardedFetch(loopback, ["http:"]) });
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("OpenAiProvider.stream", () => {
  it("sends the documented request and yields text, usage of the last chunk and the stop reason", async () => {
    handler = stream(sse(TEXT), 97); // split mid-chunk to exercise the parser's buffering
    seen.length = 0;
    const events = await collect(provider.stream(REQ, new AbortController().signal));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe("/v1/chat/completions");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers["accept-encoding"]).toBe("identity");
    const body = JSON.parse(seen[0]!.body) as Record<string, unknown>;
    expect(body).toEqual({
      model: "gpt-test-fast",
      messages: [
        { role: "system", content: "rules" },
        { role: "user", content: "<mail_data>x</mail_data>\n\ngo" },
      ],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 300, // not api.openai.com: the widely known field
    });
    expect(events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("")).toBe("Zdravo, svet ✓");
    expect(events.filter((e) => e.type === "usage")).toEqual([{ type: "usage", usage: { inputTokens: 42, outputTokens: 7 } }]);
    expect(events.at(-2)).toEqual({ type: "turn", content: [{ type: "text", text: "Zdravo, svet ✓" }] });
    expect(events.at(-1)).toEqual({ type: "stop", reason: "end" });
  });

  it("uses max_completion_tokens on the OpenAI API itself", async () => {
    const sent: string[] = [];
    const official = new OpenAiProvider({
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(init.body as string);
        return new Response(sse(TEXT), { status: 200 });
      }) as typeof fetch,
    });
    await collect(official.stream(REQ, new AbortController().signal));
    const body = JSON.parse(sent[0]!) as Record<string, unknown>;
    expect(body.max_completion_tokens).toBe(300);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("reasoning_effort");
  });

  it("maps finish reasons; a stream without [DONE] after the finish reason is complete", async () => {
    for (const [finish, reason] of [["length", "max_tokens"], ["content_filter", "refusal"], ["weird", "other"]] as const) {
      handler = stream(sse([chunk({ content: "a" }), chunk({}, finish)], false));
      const events = await collect(provider.stream(REQ, new AbortController().signal));
      expect(events.at(-1)).toEqual({ type: "stop", reason });
    }
  });

  it("a refusal field is shown as text and stops as a refusal", async () => {
    handler = stream(sse([chunk({ refusal: "I can't help with that." }), chunk({}, "stop")]));
    const events = await collect(provider.stream(REQ, new AbortController().signal));
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "I can't help with that." }]);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "refusal" });
  });

  it("tool calls: arguments in pieces, several calls, sent with tools and tool_choice; a bad argument JSON is null", async () => {
    handler = stream(
      sse([
        chunk({ content: "Iščem." }),
        chunk({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "search_mail", arguments: "" } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"que' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: 'ry":"račun"}' } }] }),
        chunk({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "list_folders", arguments: "{oops" } }] }),
        chunk({}, "tool_calls"),
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } },
      ]),
    );
    seen.length = 0;
    const tools = [{ name: "search_mail", description: "Search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }];
    const events = await collect(provider.stream({ ...REQ, tools, toolChoice: "auto" }, new AbortController().signal));
    const body = JSON.parse(seen[0]!.body) as Record<string, unknown>;
    expect(body.tools).toEqual([{ type: "function", function: { name: "search_mail", description: "Search", parameters: tools[0]!.inputSchema } }]);
    expect(body.tool_choice).toBe("auto");
    expect(events.filter((e) => e.type === "tool_use")).toEqual([
      { type: "tool_use", id: "call_a", name: "search_mail", input: { query: "račun" } },
      { type: "tool_use", id: "call_b", name: "list_folders", input: null },
    ]);
    expect(events.find((e) => e.type === "turn")).toEqual({
      type: "turn",
      content: [
        { type: "text", text: "Iščem." },
        { type: "tool_use", id: "call_a", name: "search_mail", input: { query: "račun" } },
        { type: "tool_use", id: "call_b", name: "list_folders", input: null },
      ],
    });
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  it("a tool call that ends with finish_reason stop still counts as a tool call; tool_choice none is sent", async () => {
    handler = stream(sse([chunk({ tool_calls: [{ index: 0, id: "c", function: { name: "get_thread", arguments: '{"id":"t"}' } }] }), chunk({}, "stop")]));
    seen.length = 0;
    const events = await collect(provider.stream({ ...REQ, tools: [{ name: "get_thread", description: "d", inputSchema: {} }], toolChoice: "none" }, new AbortController().signal));
    expect((JSON.parse(seen[0]!.body) as { tool_choice: string }).tool_choice).toBe("none");
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  it("replays a tool loop conversation as Chat Completions messages", async () => {
    handler = stream(sse(TEXT));
    seen.length = 0;
    const messages = [
      { role: "user" as const, content: [{ type: "text" as const, text: "find" }] },
      { role: "assistant" as const, content: [{ type: "thinking", thinking: "x", signature: "s" }, { type: "text" as const, text: "ok" }, { type: "tool_use" as const, id: "call_a", name: "search_mail", input: { q: 1 } }] },
      { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "call_a", content: "2 results" }, { type: "tool_result" as const, tool_use_id: "call_b", content: "Unknown tool.", is_error: true }] },
    ];
    await collect(provider.stream({ ...REQ, messages }, new AbortController().signal));
    expect((JSON.parse(seen[0]!.body) as { messages: unknown }).messages).toEqual([
      { role: "system", content: "rules" },
      { role: "user", content: "find" },
      { role: "assistant", content: "ok", tool_calls: [{ id: "call_a", type: "function", function: { name: "search_mail", arguments: '{"q":1}' } }] },
      { role: "tool", tool_call_id: "call_a", content: "2 results" },
      { role: "tool", tool_call_id: "call_b", content: "[error] Unknown tool." },
    ]);
    expect(toChatMessages("s", [{ role: "assistant", content: [{ type: "tool_use", id: "x", name: "n", input: null }] }])[1]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "x", type: "function", function: { name: "n", arguments: "{}" } }] });
  });

  it("maps HTTP errors to stable codes and keeps nothing of the body", async () => {
    const cases: [number, string, string][] = [
      [401, '{"error":{"message":"Incorrect API key provided: sk-...secret","code":"invalid_api_key"}}', "invalid_key"],
      [403, "{}", "permission"],
      [404, '{"error":{"code":"model_not_found"}}', "bad_request"],
      [429, '{"error":{"code":"insufficient_quota"}}', "rate_limited"],
      [400, '{"error":{"code":"context_length_exceeded"}}', "too_large"],
      [400, '{"error":{"code":"invalid_value","message":"echo of input"}}', "bad_request"],
      [500, "oops", "unavailable"],
      [502, "", "unavailable"],
      [503, "", "overloaded"],
    ];
    for (const [status, body, code] of cases) {
      handler = (_req, _body, res) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(body);
      };
      const err = await failure(() => collect(provider.stream(REQ, new AbortController().signal)));
      expect({ status, code: err.code }).toEqual({ status, code });
      expect(err.message).not.toContain("secret");
      expect(err.message).not.toContain("echo");
    }
  });

  it("an error chunk mid-stream, a malformed chunk and a stream cut before the finish reason fail", async () => {
    handler = stream(sse([chunk({ content: "a" }), { error: { message: "server had an error", type: "server_error", code: null } }]));
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("unavailable");
    handler = stream(sse([chunk({ content: "a" }), { error: { code: "context_length_exceeded" } }]));
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("too_large");
    handler = stream("data: {not json\n\n");
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("unavailable");
    handler = stream(sse([chunk({ content: "half" })], false));
    expect((await failure(() => collect(provider.stream(REQ, new AbortController().signal)))).code).toBe("network");
  });

  it("the gateway's timeout is a timeout; a refused connection is a network failure", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify(chunk({ content: "a" }))}\n\n`); // then nothing
    };
    const err = await failure(() => collect(provider.stream(REQ, AbortSignal.timeout(150))));
    expect(err.code).toBe("timeout");
    const closed = new OpenAiProvider({ baseUrl: "http://localhost:1/v1", fetch: guardedFetch({ ...loopback, ports: new Set([1]) }, ["http:"]) });
    expect((await failure(() => collect(closed.stream(REQ, new AbortController().signal)))).code).toBe("network");
  });
});

describe("OpenAiProvider.checkKey", () => {
  it("lists models with the key (no tokens) and maps a rejected key", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"object":"list","data":[{"id":"gpt-test-fast"}]}');
    };
    seen.length = 0;
    await provider.checkKey(KEY, new AbortController().signal);
    expect(seen.map((s) => [s.method, s.url, s.headers.authorization])).toEqual([["GET", "/v1/models", `Bearer ${KEY}`]]);
    handler = (_req, _body, res) => {
      res.writeHead(401);
      res.end();
    };
    expect((await failure(() => provider.checkKey("sk-wrong", new AbortController().signal))).code).toBe("invalid_key");
  });
});

describe("base URL guard (SSRF)", () => {
  it("accepts https API prefixes on a host name and normalises them", () => {
    expect(normalizeBaseUrl("https://api.openai.com/v1/")).toEqual({ ok: true, url: "https://api.openai.com/v1" });
    expect(normalizeBaseUrl(" https://openrouter.ai/api/v1 ")).toEqual({ ok: true, url: "https://openrouter.ai/api/v1" });
    expect(normalizeBaseUrl("https://LLM.Example.com:8443/v1")).toEqual({ ok: true, url: "https://llm.example.com:8443/v1" });
  });

  it("refuses http, other ports, IP literals, credentials, query, single labels and junk", () => {
    expect(normalizeBaseUrl("http://api.openai.com/v1")).toEqual({ ok: false, issue: "not_https" });
    expect(normalizeBaseUrl("https://llm.example.com:11434/v1")).toEqual({ ok: false, issue: "port" });
    expect(normalizeBaseUrl("https://127.0.0.1/v1")).toEqual({ ok: false, issue: "not_allowed" });
    expect(normalizeBaseUrl("https://[::1]/v1")).toEqual({ ok: false, issue: "not_allowed" });
    expect(normalizeBaseUrl("https://169.254.169.254/latest")).toEqual({ ok: false, issue: "not_allowed" });
    expect(normalizeBaseUrl("https://localhost/v1")).toEqual({ ok: false, issue: "not_allowed" });
    expect(normalizeBaseUrl("https://user:pw@llm.example.com/v1")).toEqual({ ok: false, issue: "invalid" });
    expect(normalizeBaseUrl("https://llm.example.com/v1?x=1")).toEqual({ ok: false, issue: "invalid" });
    expect(normalizeBaseUrl("file:///etc/passwd")).toEqual({ ok: false, issue: "not_https" });
    expect(normalizeBaseUrl("not a url")).toEqual({ ok: false, issue: "invalid" });
    expect(normalizeBaseUrl(`https://a.example.com/${"x".repeat(300)}`)).toEqual({ ok: false, issue: "invalid" });
  });

  it("every DNS answer must be public", async () => {
    expect(await checkBaseUrl("https://llm.example.com/v1", fakeEndpointPolicy)).toEqual({ ok: true, url: "https://llm.example.com/v1" });
    expect(await checkBaseUrl("https://ollama.internal.test/v1", fakeEndpointPolicy)).toEqual({ ok: false, issue: "not_allowed" });
    expect(await checkBaseUrl("https://two.mixed.test/v1", fakeEndpointPolicy)).toEqual({ ok: false, issue: "not_allowed" });
    expect(await checkBaseUrl("https://nxdomain.test/v1", fakeEndpointPolicy)).toEqual({ ok: false, issue: "unresolvable" });
  });

  it("the transport refuses a host that resolves privately now (rebinding) and never connects", async () => {
    seen.length = 0;
    const rebound = new OpenAiProvider({ baseUrl: `http://localhost:${port}/v1`, fetch: guardedFetch({ ...loopback, isAllowedAddress: () => false }, ["http:"]) });
    expect((await failure(() => collect(rebound.stream(REQ, new AbortController().signal)))).code).toBe("blocked");
    expect((await failure(() => rebound.checkKey(KEY, new AbortController().signal))).code).toBe("blocked");
    const https = new OpenAiProvider({ baseUrl: `http://localhost:${port}/v1`, fetch: guardedFetch(loopback) });
    expect((await failure(() => https.checkKey(KEY, new AbortController().signal))).code).toBe("blocked");
    expect(seen).toEqual([]);
  });
});
