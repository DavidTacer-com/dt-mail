import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { AI_CONFIG } from "./ai.module.js";
import { loadAiConfig } from "./ai.config.js";
import { FAKE_VALID_KEY_PREFIX, FakeProvider } from "./fake.provider.js";
import { AiGateway, type AiCall, type AiEvent } from "./gateway.js";
import { MANAGED_KEY } from "./managed-key.js";
import { AI_PROVIDER } from "./provider.js";

// TASK-026-1: the gateway over the real schema and vault, with the fake provider (no network, no paid model).
// Synthetic content only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));

const fake = new FakeProvider();
let managedKey: string | null = `${FAKE_VALID_KEY_PREFIX}platform`;
const config = { ...loadAiConfig({}), callsPerMinute: 5, keyChecksPerHour: 3, maxInputChars: 5_000 };
let t: IntApp;
let gw: AiGateway;

const ALICE_KEY = `${FAKE_VALID_KEY_PREFIX}alice-SECRETPROBE-1234`;
const CALL: AiCall = { feature: "test_feature", modelClass: "fast", instructions: "Summarise.", data: [{ label: "message 1", text: "Synthetic body ZZCONTENTPROBE" }], prompt: "Summary please" };

async function run(p: Principal, call: AiCall = CALL): Promise<{ text: string; done: Extract<AiEvent, { type: "done" }> }> {
  let text = "";
  let done: Extract<AiEvent, { type: "done" }> | undefined;
  for await (const e of await gw.start(p, call)) {
    if (e.type === "text") text += e.text;
    else done = e;
  }
  return { text, done: done! };
}

async function apiError(fn: () => Promise<unknown>): Promise<{ code: string; issue?: string }> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof ApiException) return { code: err.code, ...(err.details?.[0] ? { issue: err.details[0].issue } : {}) };
    throw err;
  }
  throw new Error("expected an ApiException");
}

async function settings(p: Principal | { tenantId: string; userId: null }, values: Record<string, unknown>) {
  await t.t.db
    .insertInto("ai_settings")
    .values({ tenant_id: p.tenantId, user_id: p.userId, ...values })
    .onConflict((oc) => oc.columns(["tenant_id", "user_id"]).doUpdateSet(values))
    .execute();
}

async function byokUser(key = ALICE_KEY): Promise<Principal> {
  const p = await t.newUser();
  const id = await storeCredential(t.t.db, vault, { tenantId: p.tenantId, userId: p.userId, purpose: "ai_api_key", secret: key });
  await settings(p, { mode: "byok", credential_id: id, key_last4: key.slice(-4) });
  return p;
}

const usageRows = (p: Principal) => t.t.db.selectFrom("ai_usage").selectAll().where("user_id", "=", p.userId).orderBy("id").execute();

beforeAll(async () => {
  t = await createIntApp([], { overrides: [[AI_PROVIDER, fake], [AI_CONFIG, config], [MANAGED_KEY, { get: () => managedKey }]] });
  gw = t.app.get(AiGateway);
});
afterAll(async () => t?.close());
beforeEach(() => {
  fake.options = {};
  fake.requests.length = 0;
  managedKey = `${FAKE_VALID_KEY_PREFIX}platform`;
});

describe("off by default", () => {
  it("refuses a user without settings, and one whose own row says off, with ai_off/off; nothing is metered", async () => {
    const p = await t.newUser();
    expect(await apiError(() => gw.start(p, CALL))).toEqual({ code: "ai_off", issue: "off" });
    await settings(p, { mode: "off" });
    expect(await apiError(() => gw.start(p, CALL))).toEqual({ code: "ai_off", issue: "off" });
    expect(await usageRows(p)).toEqual([]);
    expect(fake.requests).toEqual([]);
  });
});

describe("byok", () => {
  it("opens the stored key for the call only; data reaches the provider as a delimited block in the user turn", async () => {
    const p = await byokUser();
    const { text, done } = await run(p);
    expect(text).toBe("fake reply: 1 data block(s), prompt 14 chars");
    expect(done).toMatchObject({ type: "done", stopReason: "end", mode: "byok", model: "claude-haiku-5-5" });
    const req = fake.requests[0]!;
    expect(req.apiKey).toBe(ALICE_KEY);
    expect(req.system).not.toContain("ZZCONTENTPROBE");
    expect(req.content[0]!.text).toMatch(/^<mail_data index="1" label="message 1">\nSynthetic body ZZCONTENTPROBE\n<\/mail_data>$/);
    expect(req).toMatchObject({ model: "claude-haiku-5-5", effort: "low", serverFallback: false, maxTokens: 1024 });
  });

  it("meters the call: feature, model, mode, tokens, outcome; never any text", async () => {
    const p = await byokUser();
    const { done } = await run(p);
    const rows = await usageRows(p);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ feature: "test_feature", provider: "fake", model: "claude-haiku-5-5", mode: "byok", outcome: "ok", error_code: null, input_tokens: done.inputTokens, output_tokens: done.outputTokens });
    expect(done.inputTokens).toBeGreaterThan(10);
    expect(JSON.stringify(rows)).not.toMatch(/ZZCONTENTPROBE|Summary please|SECRETPROBE|fake reply/);
  });

  it("stores the key sealed: the credentials row holds no plaintext", async () => {
    const p = await byokUser();
    const row = await t.t.db.selectFrom("credentials").selectAll().where("user_id", "=", p.userId).executeTakeFirstOrThrow();
    expect(row.purpose).toBe("ai_api_key");
    expect(Buffer.concat([row.ciphertext, row.wrapped_dek, row.nonce]).includes(Buffer.from("SECRETPROBE"))).toBe(false);
  });

  it("user B cannot use A's key, even with A's credential id written into B's row", async () => {
    const alice = await byokUser();
    const aliceCred = (await t.t.db.selectFrom("ai_settings").select("credential_id").where("user_id", "=", alice.userId).executeTakeFirstOrThrow()).credential_id;
    const bob = await t.newUser();
    await settings(bob, { mode: "byok", credential_id: aliceCred, key_last4: "1234" });
    expect(await apiError(() => gw.start(bob, CALL))).toEqual({ code: "ai_off", issue: "no_key" });
    expect(fake.requests).toEqual([]);
    expect(await usageRows(bob)).toEqual([]);
  });

  it("a key the provider rejects is ai_key_invalid; the call is metered as an error", async () => {
    const p = await byokUser("sk-ant-revoked-key-0000");
    expect(await apiError(() => run(p))).toEqual({ code: "ai_key_invalid" });
    expect(await usageRows(p)).toEqual([expect.objectContaining({ outcome: "error", error_code: "invalid_key", input_tokens: 0, output_tokens: 0 })]);
  });

  it("uses the tenant's key when the user has none", async () => {
    const tenant = await t.t.db.insertInto("tenants").values({ name: "AI tenant", slug: `ai-${Date.now()}` }).returning("id").executeTakeFirstOrThrow();
    const p = await t.newUser(tenant.id);
    const id = await storeCredential(t.t.db, vault, { tenantId: tenant.id, userId: null, purpose: "ai_api_key", secret: `${FAKE_VALID_KEY_PREFIX}tenant` });
    await settings({ tenantId: tenant.id, userId: null }, { mode: "off", credential_id: id, key_last4: "nant" });
    await settings(p, { mode: "byok" });
    await run(p);
    expect(fake.requests[0]!.apiKey).toBe(`${FAKE_VALID_KEY_PREFIX}tenant`);
  });
});

describe("managed", () => {
  it("needs the admin flag; uses the platform key; refuses when the key is not set up", async () => {
    const p = await t.newUser();
    await settings(p, { mode: "managed" });
    expect(await apiError(() => gw.start(p, CALL))).toEqual({ code: "ai_off", issue: "managed_not_allowed" });
    await settings(p, { managed_allowed: true });
    const { done } = await run(p, { ...CALL, modelClass: "smart" });
    expect(done).toMatchObject({ mode: "managed", model: "claude-sonnet-5-5" });
    expect(fake.requests[0]).toMatchObject({ apiKey: `${FAKE_VALID_KEY_PREFIX}platform`, effort: "medium", serverFallback: true });
    managedKey = null;
    expect(await apiError(() => gw.start(p, CALL))).toEqual({ code: "unavailable" });
  });

  it("enforces the monthly quota: calls run until the month's tokens reach it, then ai_quota_exceeded", async () => {
    const p = await t.newUser();
    await settings(p, { mode: "managed", managed_allowed: true, managed_monthly_tokens: 1000 });
    const first = (await run(p)).done;
    const used = first.inputTokens + first.outputTokens;
    expect(used).toBeLessThan(500);
    // Last month's usage does not count.
    await t.t.db.insertInto("ai_usage").values({ tenant_id: p.tenantId, user_id: p.userId, feature: "old", provider: "fake", model: "m", mode: "managed", input_tokens: 5000, output_tokens: 0, outcome: "ok", created_at: new Date(Date.UTC(2020, 0, 15)) }).execute();
    // One token below the quota: allowed (and that call passes it); at or over it: refused.
    await t.t.db.insertInto("ai_usage").values({ tenant_id: p.tenantId, user_id: p.userId, feature: "pad", provider: "fake", model: "m", mode: "managed", input_tokens: 999 - used, output_tokens: 0, outcome: "ok" }).execute();
    await run(p);
    const after = await gw.monthUsage(t.t.db, p, "managed");
    expect(after).toBeGreaterThanOrEqual(1000);
    const err = await apiError(() => gw.start(p, CALL));
    expect(err).toEqual({ code: "ai_quota_exceeded" });
    // BYOK usage never counts toward the managed quota.
    expect(await gw.monthUsage(t.t.db, p, "byok")).toBe(0);
  });
});

describe("limits and failures", () => {
  it("caps the input size before any provider call", async () => {
    const p = await byokUser();
    expect(await apiError(() => gw.start(p, { ...CALL, data: [{ label: "big", text: "x".repeat(6_000) }] }))).toEqual({ code: "ai_input_too_large", issue: "max_chars" });
    expect(fake.requests).toEqual([]);
  });

  it("rate-limits model calls per user per minute (another user is not affected)", async () => {
    const p = await byokUser();
    for (let i = 0; i < config.callsPerMinute; i++) await run(p);
    expect(await apiError(() => gw.start(p, CALL))).toEqual({ code: "rate_limited" });
    await run(await byokUser());
  });

  it("a failure mid-stream: ai_provider_error with the stable code, partial tokens metered, one log line without content", async () => {
    const p = await byokUser();
    fake.options = { failWith: "overloaded", failAfterChunks: 2 };
    const lines: string[] = [];
    const spies = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    for (const s of spies) s.mockImplementation(((chunk: unknown) => (lines.push(String(chunk)), true)) as never);
    let text = "";
    let err: { code: string; issue?: string } | undefined;
    try {
      err = await apiError(async () => {
        for await (const e of await gw.start(p, CALL)) if (e.type === "text") text += e.text;
      });
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(text).toBe("fake reply: 1 da"); // two chunks of 8
    expect(err).toEqual({ code: "ai_provider_error", issue: "overloaded" });
    const [row] = await usageRows(p);
    expect(row).toMatchObject({ outcome: "error", error_code: "overloaded" });
    expect(row!.input_tokens).toBeGreaterThan(0);
    const out = lines.join("\n");
    expect(lines.filter((l) => l.includes("ai_call_failed"))).toHaveLength(1);
    expect(out).toContain('"code":"overloaded"');
    expect(out).not.toMatch(/ZZCONTENTPROBE|Summary please|SECRETPROBE|fake reply|Summarise/);
  });

  it("a consumer that stops reading: the call is metered as aborted", async () => {
    const p = await byokUser();
    const stream = await gw.start(p, CALL);
    for await (const e of stream) {
      expect(e.type).toBe("text");
      break;
    }
    expect(await usageRows(p)).toEqual([expect.objectContaining({ outcome: "error", error_code: "aborted" })]);
  });
});

describe("checkKey", () => {
  it("accepts a good key, rejects a bad one (ai_key_invalid), rate-limits per hour, meters as key_check with no tokens", async () => {
    const p = await t.newUser();
    await gw.checkKey(p, `${FAKE_VALID_KEY_PREFIX}x`);
    expect(await apiError(() => gw.checkKey(p, "sk-ant-wrong"))).toEqual({ code: "ai_key_invalid" });
    await gw.checkKey(p, `${FAKE_VALID_KEY_PREFIX}y`);
    expect(await apiError(() => gw.checkKey(p, `${FAKE_VALID_KEY_PREFIX}z`))).toEqual({ code: "rate_limited" });
    const rows = await usageRows(p);
    expect(rows.map((r) => [r.feature, r.outcome, r.error_code, r.input_tokens + r.output_tokens])).toEqual([
      ["key_check", "ok", null, 0],
      ["key_check", "error", "invalid_key", 0],
      ["key_check", "ok", null, 0],
    ]);
    // Key checks do not use up the per-minute model call budget.
    expect(fake.keyChecks).toHaveLength(3);
  });
});

describe("ai_settings constraints", () => {
  it("one row per tenant and per user; a tenant row needs a mode; key id and last4 come together", async () => {
    const tenant = await t.t.db.insertInto("tenants").values({ name: "AI tenant 2", slug: `ai2-${Date.now()}` }).returning("id").executeTakeFirstOrThrow();
    await t.t.db.insertInto("ai_settings").values({ tenant_id: tenant.id, user_id: null, mode: "off" }).execute();
    await expect(t.t.db.insertInto("ai_settings").values({ tenant_id: tenant.id, user_id: null, mode: "byok" }).execute()).rejects.toThrow(/unique/);
    const p = await t.newUser(tenant.id);
    await expect(t.t.db.insertInto("ai_settings").values({ tenant_id: tenant.id, user_id: null, mode: null }).execute()).rejects.toThrow(/check/);
    await expect(t.t.db.insertInto("ai_settings").values({ tenant_id: tenant.id, user_id: p.userId, key_last4: "abcd" }).execute()).rejects.toThrow(/check/);
  });
});
