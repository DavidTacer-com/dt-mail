import { describe, expect, it } from "vitest";
import { quotaPeriod, resolveAccess, type ScopeSettings } from "./access.js";
import { DEFAULT_MODELS, loadAiConfig, AiConfigError } from "./ai.config.js";

const row = (over: Partial<ScopeSettings> = {}): ScopeSettings => ({ mode: null, credentialId: null, keyLast4: null, managedAllowed: false, managedMonthlyTokens: null, ...over });
const base = { userId: "u1", managedKeyAvailable: true, defaultMonthlyTokens: 1000 };

describe("resolveAccess", () => {
  it("is off with no rows, with a user row that follows an absent tenant, and with mode off anywhere in front", () => {
    expect(resolveAccess(base)).toEqual({ kind: "refused", mode: "off", reason: "off" });
    expect(resolveAccess({ ...base, user: row() })).toEqual({ kind: "refused", mode: "off", reason: "off" });
    expect(resolveAccess({ ...base, user: row({ mode: "off" }), tenant: row({ mode: "managed", managedAllowed: true }) })).toMatchObject({ kind: "refused", reason: "off" });
  });

  it("takes the user's mode first, then the tenant's", () => {
    expect(resolveAccess({ ...base, user: row(), tenant: row({ mode: "managed", managedAllowed: true }) })).toEqual({ kind: "managed", monthlyTokens: 1000 });
    expect(resolveAccess({ ...base, user: row({ mode: "managed" }), tenant: row({ mode: "off", managedAllowed: true }) })).toEqual({ kind: "managed", monthlyTokens: 1000 });
  });

  it("byok: the user's key first, then the tenant's; none → no_key", () => {
    const user = row({ mode: "byok", credentialId: "cu", keyLast4: "abcd" });
    const tenant = row({ mode: "off", credentialId: "ct", keyLast4: "wxyz" });
    expect(resolveAccess({ ...base, user, tenant })).toEqual({ kind: "byok", credentialId: "cu", credentialUserId: "u1", keyLast4: "abcd" });
    expect(resolveAccess({ ...base, user: row({ mode: "byok" }), tenant })).toEqual({ kind: "byok", credentialId: "ct", credentialUserId: null, keyLast4: "wxyz" });
    expect(resolveAccess({ ...base, user: row({ mode: "byok" }) })).toEqual({ kind: "refused", mode: "byok", reason: "no_key" });
  });

  it("managed needs the admin flag (user or tenant) and the platform key", () => {
    expect(resolveAccess({ ...base, user: row({ mode: "managed" }) })).toMatchObject({ kind: "refused", reason: "managed_not_allowed" });
    expect(resolveAccess({ ...base, user: row({ mode: "managed", managedAllowed: true }), managedKeyAvailable: false })).toMatchObject({ kind: "refused", reason: "managed_unavailable" });
    expect(resolveAccess({ ...base, user: row({ mode: "managed" }), tenant: row({ mode: "off", managedAllowed: true }) })).toMatchObject({ kind: "managed" });
  });

  it("quota: the user's override, then the tenant's, then the configured default", () => {
    const tenant = row({ mode: "managed", managedAllowed: true, managedMonthlyTokens: 50 });
    expect(resolveAccess({ ...base, user: row({ managedMonthlyTokens: 7 }), tenant })).toEqual({ kind: "managed", monthlyTokens: 7 });
    expect(resolveAccess({ ...base, user: row(), tenant })).toEqual({ kind: "managed", monthlyTokens: 50 });
    expect(resolveAccess({ ...base, tenant: { ...tenant, managedMonthlyTokens: null } })).toEqual({ kind: "managed", monthlyTokens: 1000 });
  });

  it("quota month is the calendar month in UTC", () => {
    expect(quotaPeriod(new Date("2026-12-31T23:59:59Z"))).toEqual({ start: new Date("2026-12-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
    expect(quotaPeriod(new Date("2026-03-01T00:00:00Z")).start).toEqual(new Date("2026-03-01T00:00:00Z"));
  });
});

describe("model classes", () => {
  it("map fast → Haiku and smart → Sonnet by default, with effort and server fallback per class", () => {
    const c = loadAiConfig({});
    expect(DEFAULT_MODELS).toEqual({ fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" });
    expect(c.classes.fast).toEqual({ model: "claude-haiku-5-5", effort: "low", serverFallback: false });
    expect(c.classes.smart).toEqual({ model: "claude-sonnet-5-5", effort: "medium", serverFallback: true });
    expect(c.managedMonthlyTokens).toBe(2_000_000);
  });

  it("take model ids, effort and fallback from the environment (no release needed)", () => {
    const c = loadAiConfig({ DT_AI_MODEL_FAST: "claude-haiku-6", DT_AI_EFFORT_SMART: "high", DT_AI_SERVER_FALLBACK_SMART: "off", DT_AI_MANAGED_MONTHLY_TOKENS: "500" });
    expect(c.classes.fast.model).toBe("claude-haiku-6");
    expect(c.classes.smart).toEqual({ model: "claude-sonnet-5-5", effort: "high", serverFallback: false });
    expect(c.managedMonthlyTokens).toBe(500);
  });

  it("refuse malformed values", () => {
    expect(() => loadAiConfig({ DT_AI_MODEL_SMART: "bad model" })).toThrow(AiConfigError);
    expect(() => loadAiConfig({ DT_AI_EFFORT_FAST: "max" })).toThrow(AiConfigError);
    expect(() => loadAiConfig({ DT_AI_MANAGED_MONTHLY_TOKENS: "0" })).toThrow(AiConfigError);
    expect(() => loadAiConfig({ DT_AI_SERVER_FALLBACK_FAST: "yes" })).toThrow(AiConfigError);
  });
});
