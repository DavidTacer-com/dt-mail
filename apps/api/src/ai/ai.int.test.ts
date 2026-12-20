import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { loadAiConfig } from "./ai.config.js";
import { AI_CONFIG } from "./ai.module.js";
import { FAKE_VALID_KEY_PREFIX, FakeProvider } from "./fake.provider.js";
import { MANAGED_KEY } from "./managed-key.js";
import { AI_PROVIDER } from "./provider.js";

// TASK-026-2: /api/v1/ai/* over HTTP with the real schema and vault and the fake provider. Synthetic keys only.

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

const fake = new FakeProvider();
const config = { ...loadAiConfig({}), keyChecksPerHour: 50 };
let managedKey: string | null = null;
let t: IntApp;

const KEY = `${FAKE_VALID_KEY_PREFIX}SECRETPROBE-Ab12`;
const KEY2 = `${FAKE_VALID_KEY_PREFIX}SECRETPROBE-Cd34`;

type Json = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function call(as: Principal, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...asPrincipal(as), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), retryAfter: res.headers.get("retry-after"), body: (res.headers.get("content-type")?.includes("json") && text ? JSON.parse(text) : {}) as Json };
}

function events(text: string): { event: string; data: Record<string, unknown> }[] {
  return text
    .split("\n\n")
    .filter((b) => b.startsWith("event:"))
    .map((b) => {
      const [e, d] = b.split("\n");
      return { event: e!.slice(7), data: JSON.parse(d!.slice(6)) as Record<string, unknown> };
    });
}

beforeAll(async () => {
  t = await createIntApp([], { overrides: [[AI_PROVIDER, fake], [AI_CONFIG, config], [MANAGED_KEY, { get: () => managedKey }]] });
});
afterAll(async () => t?.close());
beforeEach(() => {
  fake.options = {};
  managedKey = null;
});

describe("settings", () => {
  it("is off by default: no key, no plan, zero usage, no-store", async () => {
    const p = await t.newUser();
    const r = await call(p, "GET", "/ai/settings");
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect(r.body).toEqual({
      mode: "off",
      choice: null,
      ready: false,
      reason: "off",
      provider: "anthropic",
      key: null,
      endpoint: null,
      openaiDefaults: { baseUrl: "https://api.openai.com/v1", modelFast: "gpt-5.6-luna", modelSmart: "gpt-5.6-terra" },
      managedAllowed: false,
      managedAvailable: false,
      usage: { periodStart: expect.any(String), periodEnd: expect.any(String), byokTokens: 0, managedTokens: 0, managedQuota: null },
    });
  });

  it("stores a checked key sealed, shows only its last four, then own-key mode is ready", async () => {
    const p = await t.newUser();
    const r = await call(p, "PUT", "/ai/settings", { apiKey: KEY });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mode: "off", key: { label: "Anthropic ••••Ab12", source: "user" }, ready: false });
    expect(r.text).not.toContain("SECRETPROBE");
    const cred = await t.t.db.selectFrom("credentials").selectAll().where("user_id", "=", p.userId).executeTakeFirstOrThrow();
    expect(cred.purpose).toBe("ai_api_key");
    expect(Buffer.concat([cred.ciphertext, cred.wrapped_dek]).includes(Buffer.from("SECRETPROBE"))).toBe(false);
    const on = await call(p, "PUT", "/ai/settings", { mode: "byok" });
    expect(on.body).toMatchObject({ mode: "byok", choice: "byok", ready: true, reason: null });
  });

  it("a rejected key is 422 and nothing is stored; a malformed one is 400 without echoing it", async () => {
    const p = await t.newUser();
    const bad = await call(p, "PUT", "/ai/settings", { apiKey: "sk-ant-wrong-SECRETPROBE-0000" });
    expect(bad.status).toBe(422);
    expect(bad.body.error!.code).toBe("ai_key_invalid");
    expect(await t.t.db.selectFrom("credentials").select("id").where("user_id", "=", p.userId).execute()).toEqual([]);
    const malformed = await call(p, "PUT", "/ai/settings", { apiKey: "has spaces SECRETPROBE xxxxxxxxxxxx" });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error!.details).toEqual([{ field: "apiKey", issue: "matches" }]);
    expect(malformed.text).not.toContain("SECRETPROBE");
  });

  it("refuses own-key mode without a key and managed mode without the plan", async () => {
    const p = await t.newUser();
    expect((await call(p, "PUT", "/ai/settings", { mode: "byok" })).body.error).toMatchObject({ code: "validation_failed", details: [{ field: "mode", issue: "no_key" }] });
    expect((await call(p, "PUT", "/ai/settings", { mode: "managed" })).body.error).toMatchObject({ code: "validation_failed", details: [{ field: "mode", issue: "managed_not_allowed" }] });
    // The refused writes left no row (rolled back); the platform admin's SQL creates it.
    expect(await t.t.db.selectFrom("ai_settings").select("id").where("user_id", "=", p.userId).execute()).toEqual([]);
    await t.t.db.insertInto("ai_settings").values({ tenant_id: p.tenantId, user_id: p.userId, managed_allowed: true, managed_monthly_tokens: 5000 }).execute();
    const m = await call(p, "PUT", "/ai/settings", { mode: "managed" });
    expect(m.body).toMatchObject({ mode: "managed", ready: false, reason: "managed_unavailable", managedAllowed: true, usage: { managedQuota: 5000 } });
    managedKey = `${FAKE_VALID_KEY_PREFIX}platform`;
    expect((await call(p, "GET", "/ai/settings")).body).toMatchObject({ ready: true, managedAvailable: true });
  });

  it("replacing the key keeps one credential; removing it deletes the credential and turns own-key mode off", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
    const first = await t.t.db.selectFrom("credentials").select("id").where("user_id", "=", p.userId).execute();
    const r = await call(p, "PUT", "/ai/settings", { apiKey: KEY2 });
    expect(r.body).toMatchObject({ key: { label: "Anthropic ••••Cd34" }, mode: "byok" });
    expect(await t.t.db.selectFrom("credentials").select("id").where("user_id", "=", p.userId).execute()).toEqual(first);
    expect((await call(p, "PUT", "/ai/settings", { apiKey: KEY, removeKey: true })).status).toBe(400);
    const gone = await call(p, "PUT", "/ai/settings", { removeKey: true });
    expect(gone.body).toMatchObject({ mode: "off", choice: "off", key: null });
    expect(await t.t.db.selectFrom("credentials").select("id").where("user_id", "=", p.userId).execute()).toEqual([]);
  });

  it("user B neither sees nor uses A's settings or key", async () => {
    const a = await t.newUser();
    const b = await t.newUser();
    await call(a, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
    expect((await call(b, "GET", "/ai/settings")).body).toMatchObject({ mode: "off", key: null, ready: false });
    expect((await call(b, "POST", "/ai/test", {})).status).toBe(409);
    expect((await call(b, "POST", "/ai/ping", {})).body.error!.code).toBe("ai_off");
    await call(b, "PUT", "/ai/settings", { mode: "off" });
    expect((await call(a, "GET", "/ai/settings")).body).toMatchObject({ mode: "byok", key: { label: "Anthropic ••••Ab12" } });
  });

  it("refuses a cross-site write", async () => {
    const p = await t.newUser();
    expect((await call(p, "PUT", "/ai/settings", { mode: "off" }, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });
});

describe("test", () => {
  it("checks the stored key or one in the body (not stored)", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { apiKey: KEY });
    fake.keyChecks.length = 0;
    expect((await call(p, "POST", "/ai/test", {})).body).toEqual({ ok: true, label: "Anthropic ••••Ab12" });
    expect(fake.keyChecks).toEqual([KEY]);
    expect((await call(p, "POST", "/ai/test", { apiKey: KEY2 })).body).toEqual({ ok: true, label: "Anthropic ••••Cd34" });
    const bad = await call(p, "POST", "/ai/test", { apiKey: "sk-ant-revoked-00000000000" });
    expect([bad.status, bad.body.error!.code]).toEqual([422, "ai_key_invalid"]);
    expect((await call(p, "GET", "/ai/settings")).body).toMatchObject({ key: { label: "Anthropic ••••Ab12" } });
  });
});

describe("ping (SSE through the gateway)", () => {
  it("streams deltas and done end to end with the fake provider; usage shows up in settings", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
    const r = await call(p, "POST", "/ai/ping", {});
    expect(r.status).toBe(200);
    expect(r.type).toBe("text/event-stream; charset=utf-8");
    expect(r.cache).toBe("no-store, no-transform");
    const ev = events(r.text);
    const text = ev.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    expect(text).toBe("fake reply: 0 data block(s), prompt 12 chars");
    const done = ev.at(-1)!;
    expect(done).toEqual({ event: "done", data: { stopReason: "end", inputTokens: expect.any(Number), outputTokens: 11, model: "claude-haiku-5-5", mode: "byok", omittedBlocks: 0, cut: false } });
    const usage = (await call(p, "GET", "/ai/settings")).body.usage as Record<string, number>;
    expect(usage.byokTokens).toBe((done.data.inputTokens as number) + 11);
    const rows = await t.t.db.selectFrom("ai_usage").select(["feature", "outcome"]).where("user_id", "=", p.userId).where("feature", "=", "ping").execute();
    expect(rows).toEqual([{ feature: "ping", outcome: "ok" }]);
  });

  it("off: a JSON 403 before any stream", async () => {
    const p = await t.newUser();
    const r = await call(p, "POST", "/ai/ping", {});
    expect([r.status, r.type, r.body.error!.code, r.body.error!.details]).toEqual([403, "application/json; charset=utf-8", "ai_off", [{ field: "mode", issue: "off" }]]);
  });

  it("managed over quota: 429 ai_quota_exceeded with Retry-After until the next month", async () => {
    managedKey = `${FAKE_VALID_KEY_PREFIX}platform`;
    const p = await t.newUser();
    await t.t.db.insertInto("ai_settings").values({ tenant_id: p.tenantId, user_id: p.userId, mode: "managed", managed_allowed: true, managed_monthly_tokens: 10 }).execute();
    expect((await call(p, "POST", "/ai/ping", {})).status).toBe(200);
    const r = await call(p, "POST", "/ai/ping", {});
    expect([r.status, r.body.error!.code]).toEqual([429, "ai_quota_exceeded"]);
    expect(Number(r.retryAfter)).toBeGreaterThan(0);
    expect((await call(p, "GET", "/ai/settings")).body.usage).toMatchObject({ managedQuota: 10, byokTokens: 0 });
  });

  it("a provider failure mid-stream ends with event: error and its code", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
    fake.options = { failWith: "overloaded", failAfterChunks: 1 };
    const ev = events((await call(p, "POST", "/ai/ping", {})).text);
    expect(ev.map((e) => e.event)).toEqual(["delta", "error"]);
    expect(ev[1]!.data).toMatchObject({ code: "ai_provider_error", details: [{ field: "provider", issue: "overloaded" }] });
  });
});

describe("client disconnect", () => {
  it("aborts the provider call; the call is metered as aborted", async () => {
    const p = await t.newUser();
    await call(p, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
    fake.options = { delayMs: 50, chunkSize: 2 };
    const ac = new AbortController();
    const res = await fetch(`${t.url}/api/v1/ai/ping`, { method: "POST", headers: { ...asPrincipal(p), "Content-Type": "application/json" }, body: "{}", signal: ac.signal });
    const reader = res.body!.getReader();
    await reader.read(); // the first delta
    ac.abort();
    let row: { outcome: string; error_code: string | null } | undefined;
    for (let i = 0; i < 50; i++) {
      row = await t.t.db.selectFrom("ai_usage").select(["outcome", "error_code"]).where("user_id", "=", p.userId).where("feature", "=", "ping").executeTakeFirst();
      if (row?.outcome !== "pending") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(row).toEqual({ outcome: "error", error_code: "aborted" });
  });
});

describe("logs", () => {
  it("never contain a key, a prompt or a completion", async () => {
    const lines: string[] = [];
    const spies = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    for (const s of spies) s.mockImplementation(((chunk: unknown) => (lines.push(String(chunk)), true)) as never);
    try {
      const p = await t.newUser();
      await call(p, "PUT", "/ai/settings", { apiKey: KEY, mode: "byok" });
      await call(p, "PUT", "/ai/settings", { apiKey: "sk-ant-wrong-SECRETPROBE-1111" });
      await call(p, "POST", "/ai/test", {});
      await call(p, "POST", "/ai/ping", {});
      fake.options = { failWith: "unavailable", failAfterChunks: 1 };
      await call(p, "POST", "/ai/ping", {});
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const out = lines.join("\n");
    expect(out).toContain("ai_call_failed"); // the capture works: the failure was logged, by code
    expect(out).not.toMatch(/SECRETPROBE|fake reply|Pozdravljen|sk-ant-fake/);
  });
});
