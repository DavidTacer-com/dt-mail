import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { loadAiConfig } from "./ai.config.js";
import { AI_CONFIG } from "./ai.module.js";
import { FAKE_VALID_KEY_PREFIX, fakeOpenAiEndpoints, FakeProvider } from "./fake.provider.js";
import { MANAGED_KEY } from "./managed-key.js";
import { AI_OPENAI } from "./openai-endpoint.js";
import { AI_PROVIDER } from "./provider.js";

// TASK-073: own key on an OpenAI-compatible endpoint, over HTTP with the real schema and vault. Both adapters are fakes
// (the Anthropic one and the one that stands in for every OpenAI-compatible base URL); base URLs resolve through
// synthetic DNS (`fakeEndpointPolicy`). Synthetic keys only.

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

const anthropic = new FakeProvider();
const openai = fakeOpenAiEndpoints(new FakeProvider("openai"));
const config = { ...loadAiConfig({}), keyChecksPerHour: 100, callsPerMinute: 100 };
let t: IntApp;

const KEY = `${FAKE_VALID_KEY_PREFIX}OPENAIPROBE-Op12`;
const KEY2 = `${FAKE_VALID_KEY_PREFIX}OPENAIPROBE-Op34`;
const ANT = `${FAKE_VALID_KEY_PREFIX}ANTPROBE-An56`;

type Json = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function call(as: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...asPrincipal(as), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: (res.headers.get("content-type")?.includes("json") && text ? JSON.parse(text) : {}) as Json };
}

const row = (p: Principal) => t.t.db.selectFrom("ai_settings").select(["provider", "base_url", "model_fast", "model_smart", "key_last4", "mode"]).where("user_id", "=", p.userId).executeTakeFirst();
const usage = (p: Principal) => t.t.db.selectFrom("ai_usage").select(["feature", "provider", "model", "outcome"]).where("user_id", "=", p.userId).orderBy("id").execute();

async function userWithMailbox(): Promise<Principal> {
  const mb = await createTestMailbox(t.t.db, { address: `u${Math.random().toString(36).slice(2, 8)}@example.test` });
  const r = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow();
  return { tenantId: DEFAULT_TENANT_ID, userId: r.user_id };
}

beforeAll(async () => {
  t = await createIntApp([], { overrides: [[AI_PROVIDER, anthropic], [AI_OPENAI, openai], [AI_CONFIG, config], [MANAGED_KEY, { get: () => "sk-platform-fake" }]] });
});
afterAll(async () => t?.close());
beforeEach(() => {
  anthropic.options = {};
  openai.fake.options = {};
  openai.fake.requests.length = 0;
  openai.fake.keyChecks.length = 0;
  anthropic.keyChecks.length = 0;
  openai.baseUrls.length = 0;
});

describe("settings: OpenAI-compatible key", () => {
  it("saves an OpenAI key with the defaults: checked at the OpenAI API, labelled OpenAI, defaults shown", async () => {
    const p = await t.newUser();
    const r = await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      mode: "byok",
      ready: true,
      provider: "openai",
      key: { label: "OpenAI ••••Op12", source: "user" },
      endpoint: { baseUrl: null, modelFast: null, modelSmart: null },
      openaiDefaults: { baseUrl: "https://api.openai.com/v1", modelFast: "gpt-5.6-luna", modelSmart: "gpt-5.6-terra" },
    });
    expect(openai.fake.keyChecks).toEqual([KEY]);
    expect(openai.baseUrls).toEqual(["https://api.openai.com/v1"]);
    expect(anthropic.keyChecks).toEqual([]);
    expect(await row(p)).toEqual({ provider: "openai", base_url: null, model_fast: null, model_smart: null, key_last4: "Op12", mode: "byok" });
    expect(await usage(p)).toEqual([{ feature: "key_check", provider: "openai", model: "-", outcome: "ok" }]);
    expect(r.text).not.toContain("OPENAIPROBE");
  });

  it("a custom endpoint and models: normalised, labelled with its host; the default written out is stored as null", async () => {
    const p = await t.newUser();
    const r = await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl: "https://OpenRouter.ai/api/v1/", modelFast: "openai/gpt-5.6-luna", modelSmart: "mistralai/mistral-large" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ key: { label: "openrouter.ai ••••Op12" }, endpoint: { baseUrl: "https://openrouter.ai/api/v1", modelFast: "openai/gpt-5.6-luna", modelSmart: "mistralai/mistral-large" } });
    expect(openai.baseUrls).toEqual(["https://openrouter.ai/api/v1"]);
    const back = await call(p, "PUT", "/ai/settings", { baseUrl: "https://api.openai.com/v1", modelFast: "", modelSmart: null });
    expect(back.status).toBe(200);
    expect(await row(p)).toMatchObject({ base_url: null, model_fast: null, model_smart: null });
    // The stored key was checked again at the new endpoint before the move was saved.
    expect(openai.fake.keyChecks).toEqual([KEY, KEY]);
  });

  it("refuses private, local, plain-http and unresolvable endpoints (SSRF) without checking the key", async () => {
    const p = await t.newUser();
    for (const [baseUrl, issue] of [
      ["https://ollama.internal.test/v1", "not_allowed"],
      ["https://two.mixed.test/v1", "not_allowed"],
      ["https://127.0.0.1/v1", "not_allowed"],
      ["https://localhost/v1", "not_allowed"],
      ["http://llm.example.com/v1", "not_https"],
      ["https://llm.example.com:11434/v1", "port"],
      ["https://nxdomain.test/v1", "unresolvable"],
    ] as const) {
      const r = await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl });
      expect({ baseUrl, status: r.status, error: r.body.error }).toEqual({ baseUrl, status: 400, error: expect.objectContaining({ code: "validation_failed", details: [{ field: "baseUrl", issue }] }) });
    }
    expect(openai.fake.keyChecks).toEqual([]);
    expect(await row(p)).toBeUndefined();
  });

  it("a key belongs to its provider: switching needs a new key; endpoint fields only for OpenAI-compatible", async () => {
    const p = await t.newUser();
    expect((await call(p, "PUT", "/ai/settings", { apiKey: ANT, mode: "byok" })).status).toBe(200);
    const noKey = await call(p, "PUT", "/ai/settings", { provider: "openai" });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error?.details).toEqual([{ field: "apiKey", issue: "required" }]);
    const field = await call(p, "PUT", "/ai/settings", { modelFast: "gpt-x" });
    expect(field.body.error?.details).toEqual([{ field: "modelFast", issue: "openai_only" }]);
    expect((await call(p, "PUT", "/ai/settings", { modelSmart: "bad model id" })).status).toBe(400);

    const sw = await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY2, baseUrl: "https://llm.example.com/v1" });
    expect(sw.status).toBe(200);
    expect(sw.body).toMatchObject({ provider: "openai", key: { label: "llm.example.com ••••Op34" }, mode: "byok" });
    expect(await t.t.db.selectFrom("credentials").select("id").where("user_id", "=", p.userId).execute()).toHaveLength(1);

    // Back to Anthropic: a new key, the endpoint fields are cleared.
    const back = await call(p, "PUT", "/ai/settings", { provider: "anthropic", apiKey: ANT });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ provider: "anthropic", key: { label: "Anthropic ••••An56" }, endpoint: null });
    expect(await row(p)).toMatchObject({ provider: "anthropic", base_url: null, model_fast: null, model_smart: null });
  });

  it("a rejected key at the endpoint is 422 and nothing is stored", async () => {
    const p = await t.newUser();
    const r = await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: "sk-proj-wrong-OPENAIPROBE-9999", mode: "byok" });
    expect(r.status).toBe(422);
    expect(r.body.error?.code).toBe("ai_key_invalid");
    expect(await row(p)).toBeUndefined();
  });

  it("/ai/test checks the stored key at its endpoint, or a key in the body at the endpoint named", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl: "https://llm.example.com/v1" });
    openai.baseUrls.length = 0;
    expect((await call(p, "POST", "/ai/test", {})).body).toEqual({ ok: true, label: "llm.example.com ••••Op12" });
    expect((await call(p, "POST", "/ai/test", { apiKey: KEY2, provider: "openai", baseUrl: "https://api.mistral.ai/v1" })).body).toEqual({ ok: true, label: "api.mistral.ai ••••Op34" });
    expect(openai.baseUrls).toEqual(["https://llm.example.com/v1", "https://api.mistral.ai/v1"]);
    const blocked = await call(p, "POST", "/ai/test", { apiKey: KEY2, provider: "openai", baseUrl: "https://x.internal.test/v1" });
    expect(blocked.body.error?.details).toEqual([{ field: "baseUrl", issue: "not_allowed" }]);
  });
});

describe("calls with an OpenAI-compatible key", () => {
  it("every feature goes to the key's endpoint with its models and is metered as openai; managed stays Anthropic", async () => {
    const p = await userWithMailbox();
    await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl: "https://llm.example.com/v1", modelSmart: "vendor/smart-1" });
    openai.baseUrls.length = 0;
    const ping = await call(p, "POST", "/ai/ping", {});
    expect(ping.status).toBe(200);
    expect(ping.text).toContain("event: done");
    expect(openai.fake.requests.at(-1)).toMatchObject({ apiKey: KEY, model: "gpt-5.6-luna", serverFallback: false });

    openai.fake.options = { script: (_r, step) => (step === 0 ? { text: "Pogledam.", tools: [{ name: "list_mailboxes", input: {} }] } : { text: "Imate en nabiralnik." }) };
    const a = await call(p, "POST", "/ai/assistant", { messages: [{ role: "user", text: "Koliko nabiralnikov imam?" }] });
    expect(a.status).toBe(200);
    expect(a.text).toContain("Imate en nabiralnik.");
    const second = openai.fake.requests.at(-1)!;
    expect(second.model).toBe("vendor/smart-1");
    expect(second.messages!.at(-1)!.content[0]).toMatchObject({ type: "tool_result" });
    expect(openai.baseUrls).toEqual(["https://llm.example.com/v1", "https://llm.example.com/v1"]); // one adapter per call or turn
    expect(anthropic.requests).toHaveLength(0);
    expect((await usage(p)).filter((u) => u.feature !== "key_check")).toEqual([
      { feature: "ping", provider: "openai", model: "gpt-5.6-luna", outcome: "ok" },
      { feature: "assistant", provider: "openai", model: "vendor/smart-1", outcome: "ok" },
      { feature: "assistant", provider: "openai", model: "vendor/smart-1", outcome: "ok" },
    ]);

    // The managed plan uses the platform's Anthropic key, whatever the user's own key is.
    await t.t.db.updateTable("ai_settings").set({ managed_allowed: true }).where("user_id", "=", p.userId).execute();
    expect((await call(p, "PUT", "/ai/settings", { mode: "managed" })).status).toBe(200);
    await call(p, "POST", "/ai/ping", {});
    expect(anthropic.requests.at(-1)).toMatchObject({ apiKey: "sk-platform-fake", model: config.classes.fast.model });
    expect((await usage(p)).at(-1)).toMatchObject({ provider: "fake", model: config.classes.fast.model });
  });

  it("provider errors map to the usual api errors; a host that became private is a settings error", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok" });
    // Failures of the provider call arrive as the stream's `event: error`.
    const streamError = async () => {
      const r = await call(p, "POST", "/ai/ping", {});
      expect(r.status).toBe(200);
      const block = r.text.split("\n\n").find((b) => b.startsWith("event: error"))!;
      return JSON.parse(block.split("\n")[1]!.slice(6)) as { code: string; details?: unknown };
    };
    openai.fake.options = { failWith: "rate_limited" };
    expect(await streamError()).toMatchObject({ code: "ai_provider_error", details: [{ field: "provider", issue: "rate_limited" }] });
    openai.fake.options = { failWith: "invalid_key" };
    expect((await streamError()).code).toBe("ai_key_invalid");
    openai.fake.options = { failWith: "blocked" };
    expect(await streamError()).toMatchObject({ code: "validation_failed", details: [{ field: "baseUrl", issue: "not_allowed" }] });
    expect((await usage(p)).filter((u) => u.feature === "ping").map((u) => u.outcome)).toEqual(["error", "error", "error"]);
  });

  it("removing the key keeps the chosen endpoint for the next key", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl: "https://mine.example.com/v1" });
    await call(p, "PUT", "/ai/settings", { removeKey: true, mode: "off" });
    const settings = await call(p, "GET", "/ai/settings");
    expect(settings.body).toMatchObject({ key: null, endpoint: { baseUrl: "https://mine.example.com/v1" } });
  });

  it("never logs or returns the key", async () => {
    const lines: string[] = [];
    const spies = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    for (const s of spies) s.mockImplementation(((chunk: unknown) => (lines.push(String(chunk)), true)) as never);
    const bodies: string[] = [];
    try {
      const p = await t.newUser();
      bodies.push((await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: KEY, mode: "byok", baseUrl: "https://llm.example.com/v1" })).text);
      bodies.push((await call(p, "PUT", "/ai/settings", { provider: "openai", apiKey: "sk-proj-wrong-OPENAIPROBE-1111" })).text);
      bodies.push((await call(p, "GET", "/ai/settings")).text);
      bodies.push((await call(p, "POST", "/ai/test", {})).text);
      openai.fake.options = { failWith: "unavailable", failAfterChunks: 1 };
      bodies.push((await call(p, "POST", "/ai/ping", {})).text);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(lines.join("\n")).toContain("ai_call_failed");
    expect(`${lines.join("\n")}\n${bodies.join("\n")}`).not.toMatch(/OPENAIPROBE/);
  });
});
